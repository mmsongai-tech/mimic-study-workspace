import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { spawn } from "node:child_process";
import { loadDataContract, tableName, type BilingualText, type ContractTable, type DataContract, type DataUse } from "./data-contract.js";
import { parseDelimited } from "./local-analysis-inputs.js";
import { ArchiveListingError, derivedArchivePath, listArchiveEntries, listArchiveMembers, readableCompression, readMemberHead, tableMembers, TABLE_FILE_EXTENSIONS, type ArchiveEntry, type MemberHead } from "./mimic-archive.js";
import { duplicateTableText } from "./source-tables.js";
import { DERIVED_LAYER_FORMAT } from "./derived-layer.js";

/**
 * The data check: holds a MIMIC-IV zip against the data contract (config/data-contract/mimic-iv.json) before anything reads it.
 * It reads the zip's directory and the header line of each table it needs, never a data row, and prints nothing from the data
 * except table, column and member names. Setup, start (scripts/archive-check.sh through entrypoints/data-check.ts) and the
 * workspace server all use this one function, so they print the same words.
 *
 * block: the workspace cannot use this archive (a required table or column is missing, a member is unreadable or in a format the
 * readers cannot use). warn: it can, with a limit the user should know (an optional table is missing, a table only an install build
 * reads is missing while that build does not run, the layout or the version differs from the PhysioNet zip, the derived layer is
 * missing or may have been built from other data). ok: nothing to report.
 *
 * The columns listed in the contract are checked here; a question can also read other columns of a table (a schema-catalog field)
 * or an optional table, and the readers check those headers before they read (source-tables.ts).
 */
export type DataCheckLevel = "block" | "warn";
export type DataCheckCode =
  // archive_path: the path is not set, not found or a folder (archiveProblem of question-workspace, checked before this function runs).
  | "archive_path" | "unzip_missing" | "archive_unreadable" | "not_mimic_archive" | "tables_missing" | "table_duplicated" | "member_unreadable" | "member_format" | "columns_missing"
  | "optional_tables_missing" | "build_tables_missing" | "layout_differs" | "version_unknown" | "version_differs" | "derived_layer_missing" | "derived_layer_other_data" | "derived_layer_outdated";
export interface DataCheckFinding extends BilingualText { level: DataCheckLevel; code: DataCheckCode }
export interface DataCheckReport { verdict: "ok" | "warn" | "block"; findings: DataCheckFinding[] }

export interface DataCheckOptions {
  /** "install": setup (which builds the derived layer itself) hears about a derived layer only when it was built from other data; "start": also when it is missing. */
  step: "install" | "start";
  /** The client-guide step that installs (GUIDE_STEPS.install of question-workspace), named in the derived-layer messages. */
  install_step: BilingualText;
  /** The diagnosis fingerprint the current definitions give (entrypoints/derived-layer-expected); a layer recording another is outdated. */
  expected_diagnosis_fingerprint?: string;
  /**
   * The install builds that will run (setup passes them from BUILD_DERIVED and BUILD_INDEX when the layer or the index is not built
   * yet). A required table only these builds read (used_by has no questions or variable_search use) blocks only when its build
   * runs; otherwise its absence is a warning, since answering questions never reads it. Empty at start.
   */
  builds?: readonly BuildUse[];
  contract?: DataContract;
  /** How many header lines are read at once. */
  concurrency?: number;
}

/** What setup builds from the archive at install. */
export type BuildUse = Extract<DataUse, "derived_layer" | "dictionary_index">;
export const BUILD_USES: readonly BuildUse[] = ["derived_layer", "dictionary_index"];
/** The uses that read a table while questions are answered; the builds read their tables only at install. */
const RUNTIME_USES: readonly DataUse[] = ["questions", "variable_search"];
const BUILD_NAMES: Record<BuildUse, BilingualText> = { derived_layer: { zh: "衍生变量层", en: "the derived-variable layer" }, dictionary_index: { zh: "字典索引", en: "the dictionary index" } };
/** The builds of a table that answering questions never reads (microbiology cultures and hospital services: the derived layer only). */
const buildsOnly = (table: ContractTable): BuildUse[] => table.used_by.some((use) => RUNTIME_USES.includes(use)) ? [] : BUILD_USES.filter((use) => table.used_by.includes(use));

/**
 * The fingerprint of the tables a derived layer was built from: one line per table, "hosp/admissions<TAB>uncompressed size<TAB>CRC-32",
 * sorted, SHA-256, first 16 hex digits. Renaming the zip, zipping the same files again or moving them to another folder keeps it;
 * changing a table's content changes it, and so does unpacking a .csv.gz to .csv or compressing a table again although its data are
 * the same (the zip records the size and checksum of each file as stored), which is why a mismatch is worded as a possibility.
 * scripts/mimic_archive.py computes the same value when it builds the layer and writes it to derived/layer.json with the list of tables.
 */
export const archiveFingerprint = (tables: ReadonlyArray<{ table: string; size: number; crc32: string }>): string =>
  createHash("sha256").update(tables.map(({ table, size, crc32 }) => `${table}\t${size}\t${crc32.toLowerCase()}`).sort().join("\n")).digest("hex").slice(0, 16);

const finding = (level: DataCheckLevel, code: DataCheckCode, zh: string, en: string): DataCheckFinding => ({ level, code, zh, en });
const list = (names: readonly string[], language: "zh" | "en"): string => names.join(language === "zh" ? "、" : ", ");
const DOC = "docs/DATA_REQUIREMENTS.md";

/** Reads at most `limit` header lines at once. */
const mapLimited = async <T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> => {
  const results: R[] = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) { const index = next++; results[index] = await work(items[index]!); } }));
  return results;
};

/** A small member read whole (derived/layer.json); undefined when it cannot be read. */
const readSmallMember = (archivePath: string, member: string): Promise<string | undefined> => new Promise((resolve) => {
  const child = spawn("unzip", ["-p", archivePath, member], { stdio: ["ignore", "pipe", "ignore"] }); const chunks: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk)); child.once("error", () => resolve(undefined));
  child.once("close", (code) => resolve(code === 0 ? Buffer.concat(chunks).toString("utf8") : undefined));
});

/** Member names whose last part looks like a contract table under another folder, extension or case: shown so the user sees what was found. */
const lookalikes = (members: readonly string[], table: ContractTable): string[] => members.filter((member) => {
  if (member.startsWith("__MACOSX/") || member.endsWith("/")) return false;
  const file = member.split("/").at(-1)!.toLowerCase();
  return [table.table, ...TABLE_FILE_EXTENSIONS.map((extension) => `${table.table}${extension}`)].includes(file);
});

/** Messages for a member whose first line cannot be read as a CSV header. */
type FormatProblem = Exclude<MemberHead, { kind: "line" }> | { kind: "bom" } | { kind: "separator"; separator: "tab" | "semicolon" } | { kind: "compression"; method: string };
const formatProblem = (member: string, table: ContractTable, head: FormatProblem, version: string): DataCheckFinding => {
  const original = { zh: "请换回从 PhysioNet 下载的原版文件。", en: "Put back the original file from PhysioNet." };
  const optional = table.requirement === "optional";
  switch (head.kind) {
    case "unreadable": return finding("block", "member_unreadable",
      `数据包里的 ${member} 读不出来（文件可能损坏或不完整，或用了平台不支持的压缩方式）。请从 PhysioNet 重新下载 mimic-iv-${version}.zip${optional ? "，或者把这张可选的表从 zip 里删掉" : ""}。`,
      `${member} in the data file cannot be read (it may be damaged or incomplete, or compressed in a way the platform does not support). Download mimic-iv-${version}.zip from PhysioNet again${optional ? ", or remove this optional table from the zip" : ""}.`);
    case "not_gzip": return finding("block", "member_format",
      `${member} 的名字以 .gz 结尾，但内容不是 gzip 压缩的 CSV，平台读不了。${original.zh}`, `${member} is named .gz but is not a gzip-compressed CSV, so the platform cannot read it. ${original.en}`);
    case "gzip_named_csv": return finding("block", "member_format",
      `${member} 的名字以 .csv 结尾，但内容是 gzip 压缩的，平台读不了。请把它改名为 ${table.table}.csv.gz，或者换回从 PhysioNet 下载的原版文件。`,
      `${member} is named .csv but its content is gzip-compressed, so the platform cannot read it. Rename it to ${table.table}.csv.gz, or put back the original file from PhysioNet.`);
    case "empty": return finding("block", "member_format", `${member} 是空的，没有表头。${original.zh}`, `${member} is empty: it has no header line. ${original.en}`);
    case "no_line_break": return finding("block", "member_format",
      `${member} 开头很长一段都没有换行，读不到表头，不是平台能读的 CSV。${original.zh}`, `${member} has no line break near its start, so it has no header line the platform can read. ${original.en}`);
    case "bom": return finding("block", "member_format",
      `${member} 开头带有 BOM 标记（常见于用 Excel 另存为“CSV UTF-8”），平台会读错第一列。${original.zh}请不要用 Excel 保存数据表。`,
      `${member} starts with a byte-order mark (common after saving as "CSV UTF-8" in Excel), so the platform would misread its first column. ${original.en} Do not save the tables with Excel.`);
    case "compression": return finding("block", "member_format",
      `${member} 在 zip 里用 ${head.method} 方式压缩（Windows 自带的压缩对大文件有时这样做），平台的安装步骤读不了。请换回从 PhysioNet 下载的原版 mimic-iv-${version}.zip，不要重新压缩。`,
      `${member} is compressed in the zip with ${head.method} (Windows' built-in compression sometimes does this for large files), which the platform's install steps cannot read. Use the original mimic-iv-${version}.zip from PhysioNet and do not zip it again.`);
    case "separator": return finding("block", "member_format",
      `${member} 用${head.separator === "tab" ? "制表符" : "分号"}分隔各列，平台只能读逗号分隔的 CSV。${original.zh}请不要用 Excel 保存数据表。`,
      `${member} separates its columns with ${head.separator === "tab" ? "tabs" : "semicolons"}; the platform reads comma-separated CSV only. ${original.en} Do not save the tables with Excel.`);
  }
};

/** The PhysioNet layout of a table: mimic-iv-<version>/<module>/<table>.csv.gz. */
const canonicalMember = (table: ContractTable, version: string): string => `mimic-iv-${version}/${tableName(table)}.csv.gz`;
/** The version a folder above the module folders names: mimic-iv-3.1/ (the zip) or mimiciv/3.1/ (a PhysioNet download folder). */
const folderVersion = (prefix: string): string | undefined => /(?:^|\/)mimic-?iv[-_/]v?(\d+(?:\.\d+)+)\/$/iu.exec(prefix)?.[1];

const derivedLayerFindings = async (archivePath: string, members: readonly string[], entries: ReadonlyMap<string, ArchiveEntry> | undefined, options: DataCheckOptions): Promise<DataCheckFinding[]> => {
  const derived = derivedArchivePath(archivePath); const install = options.install_step;
  if (!(await stat(derived).catch(() => undefined))?.isFile()) {
    return options.step === "install" ? [] : [finding("warn", "derived_layer_missing",
      `没有找到衍生变量层 ${derived}（急性肾损伤、eGFR、再入院、SOFA、器官支持等变量来自它）。需要这些变量的问题会停下并说明原因，其余问题照常。要建立它，请复制${install.zh}的整条命令（含 BUILD_DERIVED=1）运行一次；如果您只是给数据文件改了名字，也可以把原来的衍生变量层文件改名为 ${basename(derived)}。`,
      `The derived-variable layer ${derived} was not found (acute kidney injury, eGFR, readmission, SOFA, organ support and other variables come from it). Questions that need these variables stop with a message; everything else works. To build it, copy the whole command of ${install.en} (including BUILD_DERIVED=1) and run it once; if you only renamed the data file, you can rename the old derived-layer file to ${basename(derived)} instead.`)];
  }
  let layer: { archive_fingerprint?: unknown; archive_tables?: unknown; diagnosis_fingerprint?: unknown; format?: unknown } | undefined;
  try { layer = JSON.parse((await readSmallMember(derived, "derived/layer.json")) ?? "") as typeof layer; } catch { layer = undefined; }
  // A layer built from earlier diagnosis definitions (a platform update added or changed one) answers with other meanings, so the
  // platform refuses it; setup rebuilds it by itself, keeping the old file under another name (scripts/setup-new-machine.sh).
  // A layer whose record cannot be read here is not judged (as for the archive fingerprint below); the runner checks it when used.
  // A layer of an older format (before 2: admission-level items without the discharge time) is refused by the runner the same way, so
  // setup rebuilds it too; a pilot.1 layer otherwise passed setup and every question using it stopped at run time.
  const olderFormat = Boolean(layer) && (typeof layer!.format === "number" ? layer!.format : 1) < DERIVED_LAYER_FORMAT;
  const otherDefinitions = Boolean(options.expected_diagnosis_fingerprint && layer && layer.diagnosis_fingerprint !== options.expected_diagnosis_fingerprint);
  if (olderFormat || otherDefinitions) {
    return [finding("warn", "derived_layer_outdated",
      `衍生变量层 ${derived} 是${olderFormat ? "旧版平台建的（格式较旧）" : "按旧版本的诊断定义建的"}，需要按现在的版本重建。${options.step === "install" ? "运行时带上 BUILD_DERIVED=1，安装会自动重建（约 10–30 分钟），旧文件改名保留。" : `重建之前，用到再入院、既往史、SOFA 等衍生变量的问题会停下；请复制${install.zh}的整条命令（含 BUILD_DERIVED=1）重新运行，它会自动重建，旧文件改名保留。`}`,
      `The derived-variable layer ${derived} was built ${olderFormat ? "by an earlier platform version (an older format)" : "from an earlier version of the diagnosis definitions"} and must be rebuilt for the current one. ${options.step === "install" ? "With BUILD_DERIVED=1 the install rebuilds it by itself (about 10–30 minutes) and keeps the old file under another name." : `Until it is rebuilt, questions that use derived variables (readmission, history, SOFA and others) stop; copy the whole command of ${install.en} (including BUILD_DERIVED=1) and run it again: it rebuilds the layer and keeps the old file under another name.`}`)];
  }
  // A layer built before the fingerprint was recorded (or unreadable here) cannot be compared; the runner checks its definitions.
  if (typeof layer?.archive_fingerprint !== "string" || !Array.isArray(layer.archive_tables) || !layer.archive_tables.every((table) => typeof table === "string" && /^(hosp|icu)\/[a-z_]+$/u.test(table))) return [];
  if (!entries) return [];
  const current: Array<{ table: string; size: number; crc32: string }> = []; let comparable = true;
  for (const name of layer.archive_tables as string[]) {
    const [module, table] = name.split("/") as [string, string];
    const found = tableMembers(members, module, table);
    const entry = found.length === 1 ? entries.get(found[0]!) : undefined;
    // A table the layer was built from that is missing now is a table only the build reads (any other blocks the archive before
    // this point): the build_tables_missing note says the layer cannot be compared. A name unzip lists differently cannot be either.
    if (found.length !== 1 || !entry) { comparable = false; break; }
    current.push({ table: name, ...entry });
  }
  if (!comparable || archiveFingerprint(current) === layer.archive_fingerprint) return [];
  // The size and checksum the zip records change with the data, and also when a table was only unpacked or compressed again: the
  // note names both and does not state other data as a fact.
  return [finding("warn", "derived_layer_other_data",
    `衍生变量层 ${derived} 和现在的数据文件对不上：建层时记录的各表大小和校验值，和数据文件里现在的不一样。如果您只是把 .csv.gz 解压成 .csv 或重新压缩过，数据没变，也会看到这条提醒，可以不处理。如果数据确实换过（例如换了版本，或只保留了一部分病人），用到衍生变量的结果会和现在的数据对不上：请删除 ${derived}，再复制${install.zh}的整条命令（含 BUILD_DERIVED=1）重新运行。`,
    `The derived-variable layer ${derived} does not match the current data file: the size and checksum of each table recorded when it was built differ from those in the data file now. If you only unpacked .csv.gz to .csv or compressed the files again, the data is unchanged and you will still see this note; you can leave it. If the data did change (another version, or only some patients kept), results that use derived variables would not match it: delete ${derived}, then copy the whole command of ${install.en} (including BUILD_DERIVED=1) and run it again.`)];
};

/** Checks one archive against the data contract. Never throws for a bad archive: every problem is a finding. */
export const checkArchiveData = async (archivePath: string, options: DataCheckOptions): Promise<DataCheckReport> => {
  const contract = options.contract ?? await loadDataContract();
  const version = contract.data_version; const zip = `mimic-iv-${version}.zip`;
  const report = (findings: DataCheckFinding[]): DataCheckReport => ({ verdict: findings.some(({ level }) => level === "block") ? "block" : findings.length ? "warn" : "ok", findings });
  let members: string[];
  try { members = await listArchiveMembers(archivePath); } catch (error) {
    // The same words as the earlier shell check (scripts/archive-check.sh) printed.
    return report([error instanceof ArchiveListingError && error.reason === "unzip_missing"
      ? finding("block", "unzip_missing", `没有找到 unzip 命令，无法读取 ${archivePath}。Windows（WSL2 Ubuntu）请运行：sudo apt install -y unzip ，然后再运行本命令。`, `The unzip command is not installed, so ${archivePath} cannot be read. On Windows (WSL2 Ubuntu) run: sudo apt install -y unzip , then run this command again.`)
      : finding("block", "archive_unreadable", `${archivePath} 不是可读取的 zip 文件（可能没有下载完整）。请从 PhysioNet 重新下载 ${zip}。`, `${archivePath} is not a readable zip file (the download may be incomplete). Download ${zip} from PhysioNet again.`)]);
  }

  const findings: DataCheckFinding[] = [];
  const resolved: Array<{ table: ContractTable; member: string }> = []; const missing: ContractTable[] = [];
  for (const table of contract.tables) {
    const found = tableMembers(members, table.module, table.table);
    if (found.length === 1) resolved.push({ table, member: found[0]! });
    else if (found.length === 0) missing.push(table);
    else { const text = duplicateTableText(tableName(table), found, canonicalMember(table, version)); findings.push(finding("block", "table_duplicated", text.zh, text.en)); }
  }
  const missingRequired = missing.filter(({ requirement }) => requirement === "required");
  // A required table only an install build reads is needed when that build runs; otherwise answering questions goes on without it.
  const builds = options.builds ?? [];
  const notBuilt = missingRequired.filter((table) => { const only = buildsOnly(table); return only.length > 0 && !only.some((use) => builds.includes(use)); });
  const needed = missingRequired.filter((table) => !notBuilt.includes(table));
  const found = missingRequired.flatMap((table) => lookalikes(members, table)).slice(0, 3);
  const required = contract.tables.filter(({ requirement }) => requirement === "required");
  if (missingRequired.length === required.length && !found.length && !findings.length) {
    return report([finding("block", "not_mimic_archive",
      `${archivePath} 里找不到 MIMIC-IV 的表（例如 hosp/admissions.csv.gz、icu/icustays.csv.gz），不是 MIMIC-IV 数据包。请使用从 PhysioNet 下载的 ${zip}。`,
      `${archivePath} holds none of the MIMIC-IV tables (such as hosp/admissions.csv.gz and icu/icustays.csv.gz), so it is not the MIMIC-IV archive. Use ${zip} downloaded from PhysioNet.`)]);
  }
  if (needed.length) {
    const hint = found.length ? {
      zh: `找到了 ${list(found, "zh")}，但位置或名字不对：每张表必须是名为 hosp 或 icu 的文件夹里的“表名.csv.gz”（或 .csv），名字全部小写。`,
      en: `Found ${list(found, "en")}, but in the wrong place or under another name: each table must be "<table>.csv.gz" (or .csv) inside a folder named hosp or icu, all in lower case. `,
    } : { zh: "", en: "" };
    findings.push(finding("block", "tables_missing",
      `数据包里缺少平台必需的表：${list(needed.map((table) => `${tableName(table)}（${table.content.zh}）`), "zh")}。${hint.zh}请使用从 PhysioNet 下载的完整 ${zip}；如果您整理过数据，请把这些表按原来的文件夹和文件名（例如 hosp/labevents.csv.gz）放回 zip 里。说明见 ${DOC}。`,
      `The data file lacks tables the platform needs: ${list(needed.map((table) => `${tableName(table)} (${table.content.en})`), "en")}. ${hint.en}Use the complete ${zip} from PhysioNet; if you reorganised the data, put these tables back into the zip with their original folder and file names (for example hosp/labevents.csv.gz). See ${DOC}.`));
  }
  if (notBuilt.length && !needed.length) {
    const uses = BUILD_USES.filter((use) => notBuilt.some((table) => buildsOnly(table).includes(use)));
    const named = { zh: uses.map((use) => BUILD_NAMES[use].zh).join("和"), en: uses.map((use) => BUILD_NAMES[use].en).join(" and ") };
    findings.push(finding("warn", "build_tables_missing",
      `数据包里没有这些表：${list(notBuilt.map((table) => `${tableName(table)}（${table.content.zh}）`), "zh")}。回答问题时不读它们，只有建立${named.zh}时需要：已经建好的${named.zh}照常使用（平台无法再核对它是否用这份数据建立）；没有它们就不能重新建立${named.zh}。要建立时，请先把这些表按原来的文件夹和文件名（例如 ${canonicalMember(notBuilt[0]!, version)}）放回 zip。说明见 ${DOC}。`,
      `The data file has none of these tables: ${list(notBuilt.map((table) => `${tableName(table)} (${table.content.en})`), "en")}. Answering questions never reads them; only building ${named.en} does. ${named.en.charAt(0).toUpperCase()}${named.en.slice(1)}, if already built, is used as it is (the platform can no longer check that it was built from this data), but it cannot be built again without them. Before building it, put these tables back into the zip with their original folder and file names (for example ${canonicalMember(notBuilt[0]!, version)}). See ${DOC}.`));
  }
  // Optional tables are reported once the required ones are all there: until then they may only be misplaced like the others.
  const missingOptional = missing.filter(({ requirement }) => requirement === "optional");
  if (missingOptional.length && !needed.length) findings.push(finding("warn", "optional_tables_missing",
    `数据包里没有这些可选的表：${missingOptional.map((table) => `${tableName(table)}——${table.without!.zh}`).join("；")}。其余问题照常，不需要处理。`,
    `The data file has none of these optional tables: ${missingOptional.map((table) => `${tableName(table)}: ${table.without!.en}`).join("; ")}. Everything else works; nothing needs to be done.`));

  // A compression only unzip reads (Deflate64 and others) would stop the Python install steps: named before any header is read.
  const entries = await listArchiveEntries(archivePath).catch(() => undefined);
  const compressed = resolved.filter(({ member }) => { const method = entries?.get(member)?.method; return method !== undefined && !readableCompression(method); });
  for (const { table, member } of compressed) findings.push(formatProblem(member, table, { kind: "compression", method: entries!.get(member)!.method.replace(/^Def64.*$/u, "Deflate64") }, version));
  // The header line of every other table found: the readers match columns by these exact names.
  const readable = resolved.filter((item) => !compressed.includes(item));
  const heads = await mapLimited(readable, options.concurrency ?? 4, async ({ member }) => readMemberHead(archivePath, member));
  readable.forEach(({ table, member }, index) => {
    const head = heads[index]!;
    if (head.kind !== "line") { findings.push(formatProblem(member, table, head, version)); return; }
    if (head.line.startsWith("\uFEFF")) { findings.push(formatProblem(member, table, { kind: "bom" }, version)); return; }
    const columns = parseDelimited(head.line);
    if (columns.length === 1 && /[\t;]/u.test(head.line)) { findings.push(formatProblem(member, table, { kind: "separator", separator: head.line.includes("\t") ? "tab" : "semicolon" }, version)); return; }
    const absent = table.columns.filter((column) => !columns.includes(column));
    if (!absent.length) return;
    const near = absent.flatMap((column) => columns.filter((name) => name !== column && name.trim().toLowerCase() === column)).slice(0, 3);
    const hint = near.length ? { zh: `（找到了 ${list(near, "zh")}：列名要和原版完全一样，全部小写，没有空格。）`, en: `(Found ${list(near, "en")}: column names must be exactly as in the original, in lower case, without spaces.) ` } : { zh: "", en: "" };
    findings.push(finding("block", "columns_missing",
      `${member} 缺少这些列：${list(absent, "zh")}。${hint.zh}平台按 PhysioNet 原版的列名读取，列不能删除或改名。请换回从 PhysioNet 下载的原版 ${tableName(table)} 表。`,
      `${member} lacks these columns: ${list(absent, "en")}. ${hint.en}The platform reads the column names of the PhysioNet original, so columns cannot be removed or renamed. Put back the original ${tableName(table)} table from PhysioNet.`));
  });

  // Layout and version: they work, but the user should know they differ from the PhysioNet zip.
  if (resolved.length) {
    // The folders above the module folder: mimic-iv-3.1/ in the PhysioNet zip, empty when hosp/ and icu/ are at the top.
    const prefixOf = ({ table, member }: { table: ContractTable; member: string }): string => member.slice(0, member.lastIndexOf(`${tableName(table)}.csv`));
    const different = resolved.find((item) => item.member !== canonicalMember(item.table, version));
    if (different) findings.push(finding("warn", "layout_differs",
      `数据包的文件夹或文件名和 PhysioNet 原版不同（原版是 ${canonicalMember(different.table, version)}，这里是 ${different.member}），但平台可以读取，不需要处理。`,
      `The folders or file names in the data file differ from the PhysioNet original (the original has ${canonicalMember(different.table, version)}, this file has ${different.member}), but the platform can read them; nothing needs to be done.`));
    const versions = [...new Set(resolved.map((item) => folderVersion(prefixOf(item))))];
    const named = versions.filter((value): value is string => value !== undefined);
    if (!named.length) findings.push(finding("warn", "version_unknown",
      `数据包里没有 mimic-iv-${version} 这样标明版本的文件夹，无法确认数据版本。平台按 MIMIC-IV ${version} 设计和检查；如果这不是 ${version}，结果和报告里关于数据的说明可能不准。`,
      `The data file has no folder that names its version (such as mimic-iv-${version}), so the data version cannot be confirmed. The platform is built and checked on MIMIC-IV ${version}; if this is not ${version}, the results and the report's notes on the data may not be accurate.`));
    else if (named.some((value) => value !== version)) findings.push(finding("warn", "version_differs",
      `数据包的文件夹名表明这是 MIMIC-IV ${list(named, "zh")}。平台按 MIMIC-IV ${version} 设计和检查；用其他版本时，结果和报告里关于数据的说明可能不准。`,
      `The folder names in the data file say this is MIMIC-IV ${list(named, "en")}. The platform is built and checked on MIMIC-IV ${version}; with another version the results and the report's notes on the data may not be accurate.`));
  }

  // The derived layer is compared only with an archive the workspace can use; a blocked archive is fixed first.
  if (!findings.some(({ level }) => level === "block")) findings.push(...await derivedLayerFindings(archivePath, members, entries, options));
  return report(findings);
};
