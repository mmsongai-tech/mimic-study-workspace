import { spawn } from "node:child_process";
import { createGunzip } from "node:zlib";

/**
 * How the platform finds and opens MIMIC-IV tables in the local zip: one place for the readers (cohort extraction, variable
 * search, evidence profiles) and the data check, so the check accepts exactly what the readers can read. The Python steps
 * (derived layer, dictionary index) follow the same rules in scripts/mimic_archive.py.
 *
 * A table is the member `<module>/<table>.csv.gz` (as PhysioNet ships it) or `<module>/<table>.csv` (uncompressed), under any
 * folder or none: mimic-iv-3.1/hosp/labevents.csv.gz, data/hosp/labevents.csv and hosp/labevents.csv.gz all hold hosp/labevents.
 * The module folder (hosp, icu) and the file name must be as PhysioNet names them, in lower case. macOS metadata (__MACOSX/) is
 * never a table. The archive is read with `unzip`, which also handles zips made again by Finder, Windows or `zip`.
 */
export const TABLE_FILE_EXTENSIONS = [".csv.gz", ".csv"] as const;

/** A member is gunzipped when it is read exactly when its name ends in .gz. */
export const isGzipMember = (member: string): boolean => member.endsWith(".gz");

/** The members of a zip listing that hold one table; more than one means the archive holds copies and the table is ambiguous. */
export const tableMembers = (members: readonly string[], module: string, table: string): string[] => members.filter((member) => !member.startsWith("__MACOSX/")
  && TABLE_FILE_EXTENSIONS.some((extension) => { const tail = `${module}/${table}${extension}`; return member === tail || member.endsWith(`/${tail}`); }));

/**
 * The derived-variable layer sits next to the archive under the archive's name without a final ".zip", plus "-derived.zip":
 * mimic-iv-3.1.zip → mimic-iv-3.1-derived.zip, my-data → my-data-derived.zip. scripts/setup-new-machine.sh and
 * scripts/derived/build_derived.py name it the same way.
 */
export const derivedArchivePath = (archivePath: string): string => `${archivePath.replace(/\.zip$/u, "")}-derived.zip`;

/** Why a zip could not be listed: the unzip tool is missing, or the file is not a zip it can read. */
export class ArchiveListingError extends Error {
  constructor(readonly reason: "unzip_missing" | "unreadable") { super(reason === "unzip_missing" ? "The unzip command is not installed." : "Unable to inspect the local MIMIC archive."); }
}

const unzipOutput = (args: string[]): Promise<string> => new Promise((resolve, reject) => {
  const child = spawn("unzip", args, { stdio: ["ignore", "pipe", "ignore"] }); const chunks: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  child.once("error", (error: NodeJS.ErrnoException) => reject(new ArchiveListingError(error.code === "ENOENT" ? "unzip_missing" : "unreadable")));
  child.once("close", (code) => code === 0 ? resolve(Buffer.concat(chunks).toString("utf8")) : reject(new ArchiveListingError("unreadable")));
});

/** The member names of a zip, as `unzip -Z1` prints them (the names `unzip -p` reads). Rejects with an ArchiveListingError. */
export const listArchiveMembers = async (archivePath: string): Promise<string[]> => (await unzipOutput(["-Z1", archivePath])).split(/\r?\n/u).filter(Boolean);

/** One member as the zip's directory describes it: uncompressed size, CRC-32 and compression method as `unzip -v` names it. */
export interface ArchiveEntry { size: number; crc32: string; method: string }

/** Every member's directory entry (`unzip -v`); nothing is decompressed. */
export const listArchiveEntries = async (archivePath: string): Promise<Map<string, ArchiveEntry>> => new Map((await unzipOutput(["-v", archivePath])).split(/\r?\n/u).flatMap((line) => {
  const match = /^\s*(\d+)\s+(\S+)\s+\d+\s+\S+\s+\S+\s+\S+\s+([0-9a-f]{8})\s+(.+)$/u.exec(line);
  return match ? [[match[4]!, { size: Number(match[1]), crc32: match[3]!, method: match[2]! }] as const] : [];
}));

/**
 * Whether every reader can decompress a member: stored or deflated, what PhysioNet, Finder, `zip` and Python write. unzip reads
 * more methods (Deflate64, which Windows' own compression can use for large files), but Python's zipfile, which builds the derived
 * layer and the dictionary index, does not.
 */
export const readableCompression = (method: string): boolean => method === "Stored" || method.startsWith("Defl:");

/** The start of one member: its first line, or why there is none. Only the first bytes are decompressed; no data row is read. */
export type MemberHead =
  | { kind: "line"; line: string }
  /** The member has no bytes, or its gzip holds no text. */
  | { kind: "empty" }
  /** unzip or gunzip failed: a damaged or incomplete member, or a compression unzip cannot read. */
  | { kind: "unreadable" }
  /** The name ends in .gz but the bytes are not gzip. */
  | { kind: "not_gzip" }
  /** The name ends in .csv but the bytes are gzip. */
  | { kind: "gzip_named_csv" }
  /** No line break in the first HEAD_LIMIT bytes of text: not a CSV the readers can use. */
  | { kind: "no_line_break" };

const HEAD_LIMIT = 1 << 20;
const GZIP_MAGIC = [0x1f, 0x8b] as const;

/** Reads the first line of one member, the way the readers start reading it, then stops unzip. */
const FORMAT_WAIT_MS = 5_000;
export const readMemberHead = (archivePath: string, member: string, timeoutMs = 60_000): Promise<MemberHead> => new Promise((resolve) => {
  // -P "": a password-protected member fails at once instead of unzip asking for the password in the terminal.
  const child = spawn("unzip", ["-P", "", "-p", archivePath, member], { stdio: ["ignore", "pipe", "ignore"] });
  const gunzip = isGzipMember(member) ? createGunzip() : undefined;
  let settled = false; let rawBytes = 0; let prefix = Buffer.alloc(0); let checked = false; const text: Buffer[] = []; let textBytes = 0;
  const finish = (result: MemberHead): void => {
    if (settled) return;
    settled = true; clearTimeout(timer);
    child.stdout.removeAllListeners("data"); child.stdout.destroy(); gunzip?.removeAllListeners("data"); gunzip?.on("error", () => undefined); gunzip?.destroy(); child.kill();
    resolve(result);
  };
  const timer = setTimeout(() => finish({ kind: "unreadable" }), timeoutMs);
  // A format verdict waits for unzip's exit status: an empty password passes traditional zip encryption's one-byte check about once
  // in 256 members, and unzip then writes scrambled bytes before failing. Those bytes are not a format problem; the failed exit says
  // the member is unreadable. The rest is drained (unzip would block on a full pipe) for at most a few seconds.
  let formatVerdict: MemberHead | undefined;
  const judgeFormat = (verdict: MemberHead): void => {
    formatVerdict = verdict; child.stdout.removeAllListeners("data"); child.stdout.on("data", () => undefined);
    setTimeout(() => finish(verdict), FORMAT_WAIT_MS).unref();
  };
  const takeText = (chunk: Buffer): void => {
    const newline = chunk.indexOf(0x0a);
    if (newline >= 0) { text.push(chunk.subarray(0, newline)); finish({ kind: "line", line: Buffer.concat(text).toString("utf8").replace(/\r$/u, "") }); return; }
    text.push(chunk); textBytes += chunk.length;
    if (textBytes > HEAD_LIMIT) finish({ kind: "no_line_break" });
  };
  const takeRaw = (chunk: Buffer): void => { if (gunzip) gunzip.write(chunk); else takeText(chunk); };
  gunzip?.on("data", takeText);
  gunzip?.once("error", () => finish({ kind: "unreadable" }));
  child.stdout.on("data", (chunk: Buffer) => {
    rawBytes += chunk.length;
    if (checked) { takeRaw(chunk); return; }
    // The gzip magic number decides whether the bytes match the name; the first chunk almost always holds both bytes.
    prefix = Buffer.concat([prefix, chunk]);
    if (prefix.length < GZIP_MAGIC.length) return;
    checked = true;
    const gzipped = prefix[0] === GZIP_MAGIC[0] && prefix[1] === GZIP_MAGIC[1];
    if ((gunzip && !gzipped) || (!gunzip && gzipped)) { judgeFormat({ kind: gunzip ? "not_gzip" : "gzip_named_csv" }); return; }
    takeRaw(prefix);
  });
  child.once("error", () => finish({ kind: "unreadable" }));
  child.once("close", (code) => {
    if (settled) return;
    if (code !== 0) { finish({ kind: "unreadable" }); return; }
    if (formatVerdict) { finish(formatVerdict); return; }
    if (!rawBytes) { finish({ kind: "empty" }); return; }
    // A single byte: never gzip, and as text a one-character line.
    if (!checked) { if (gunzip) { finish({ kind: "not_gzip" }); return; } takeText(prefix); }
    // The member ended before a line break: its only line is the header (a table without rows), or it holds no text.
    const ended = (): void => finish(textBytes ? { kind: "line", line: Buffer.concat(text).toString("utf8").replace(/\r$/u, "") } : { kind: "empty" });
    if (gunzip) { gunzip.once("end", ended); gunzip.end(); } else ended();
  });
});
