import { readFileSync } from "node:fs";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";

/**
 * Synthetic MIMIC-IV zips for tests: the table and column names of the public MIMIC-IV schema (the catalog snapshot in config/),
 * header lines only unless a test adds rows of its own. No MIMIC data. Used by the data-check tests and the start-up tests.
 */
/** `method` as a number writes the data as it is under that zip method id (for example 9, Deflate64), to test methods the readers refuse. */
export interface ZipMember { name: string; data: Buffer | string; method?: "stored" | "deflated" | number }

/** A zip of the given members, stored or deflated, with their CRC-32: what Finder, Windows or `zip` would write for small files. */
export const buildZip = (members: readonly ZipMember[]): Buffer => {
  const locals: Buffer[] = []; const centrals: Buffer[] = []; let offset = 0;
  for (const member of members) {
    const name = Buffer.from(member.name, "utf8"); const data = Buffer.isBuffer(member.data) ? member.data : Buffer.from(member.data, "utf8");
    const deflated = member.method === "deflated"; const body = deflated ? deflateRawSync(data) : data; const checksum = crc32(data) >>> 0;
    const method = typeof member.method === "number" ? member.method : deflated ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(33, 12); local.writeUInt32LE(checksum, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12); central.writeUInt16LE(33, 14); central.writeUInt32LE(checksum, 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, name, body); centrals.push(central, name); offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(members.length, 8); end.writeUInt16LE(members.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
};

type Catalog = { catalog: { relations: Array<{ schema: string; name: string; columns: Array<{ name: string }> }> } };
const catalog = JSON.parse(readFileSync(new URL("../../../../config/mimic-iv-catalog/mimic-iv-catalog.snapshot.json", import.meta.url), "utf8")) as Catalog;

/** "hosp/labevents" → its columns in the MIMIC-IV schema, for every hosp and icu table. */
export const SCHEMA_COLUMNS: ReadonlyMap<string, readonly string[]> = new Map(catalog.catalog.relations
  .filter(({ schema }) => schema === "mimiciv_hosp" || schema === "mimiciv_icu")
  .map(({ schema, name, columns }) => [`${schema.replace(/^mimiciv_/u, "")}/${name}`, columns.map((column) => column.name)]));

export interface SyntheticArchiveOptions {
  /** Folders above hosp/ and icu/; default "mimic-iv-3.1/", "" for none. */
  prefix?: string;
  extension?: ".csv.gz" | ".csv";
  method?: ZipMember["method"];
  /** Tables ("hosp/omr") left out. */
  omit?: readonly string[];
  /** Header columns that replace the schema's for a table. */
  columns?: Readonly<Record<string, readonly string[]>>;
  /** Rows (CSV text after the header line) for a table. */
  rows?: Readonly<Record<string, string>>;
  /** Members added as they are. */
  extra?: readonly ZipMember[];
}

/** The members of a synthetic MIMIC-IV zip: every hosp and icu table of the schema with its header line (gzip for .csv.gz). */
export const syntheticMimicMembers = (options: SyntheticArchiveOptions = {}): ZipMember[] => {
  const prefix = options.prefix ?? "mimic-iv-3.1/"; const extension = options.extension ?? ".csv.gz";
  const tables = [...SCHEMA_COLUMNS.entries()].filter(([table]) => !options.omit?.includes(table));
  return [
    ...tables.map(([table, columns]) => {
      const text = `${(options.columns?.[table] ?? columns).join(",")}\n${options.rows?.[table] ?? ""}`;
      return { name: `${prefix}${table}${extension}`, data: extension === ".csv.gz" ? gzipSync(text) : text, method: options.method ?? "stored" } satisfies ZipMember;
    }),
    ...(options.extra ?? []),
  ];
};

export const syntheticMimicZip = (options: SyntheticArchiveOptions = {}): Buffer => buildZip(syntheticMimicMembers(options));
