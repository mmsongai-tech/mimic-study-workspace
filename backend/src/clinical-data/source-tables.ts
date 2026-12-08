import { basename } from "node:path";
import { loadDataContract, type BilingualText, type DataContract } from "./data-contract.js";
import { parseDelimited } from "./local-analysis-inputs.js";
import { derivedArchivePath, readMemberHead, tableMembers } from "./mimic-archive.js";

/**
 * What a reader (the cohort runner, the evidence profiler) needs before it reads a table for a question: the one member that holds
 * it and the columns the question uses in its header line. The data check (data-check.ts) holds the archive against the columns the
 * data contract lists; a question can also use other columns of a table (a field of the schema catalog such as admissions.insurance)
 * and the optional tables, so each reader checks the header of what it is about to read. A problem stops the question with a
 * LocalDataError in plain words, Chinese first, that names the table and the column and points to docs/DATA_REQUIREMENTS.md, instead
 * of reading nothing and reporting the patients as incomplete.
 */
export type LocalDataProblem = "table_missing" | "table_duplicated" | "table_unreadable" | "columns_missing" | "derived_layer_missing" | "derived_layer_stale";

/** A problem with the local data that stops a question. `message` holds both languages (Chinese, a line break, English). */
export class LocalDataError extends Error implements BilingualText {
  constructor(readonly code: LocalDataProblem, readonly zh: string, readonly en: string) { super(`${zh}\n${en}`); this.name = "LocalDataError"; }
}

/** A table a reader reads: a MIMIC-IV table of the archive or a table of the derived-variable layer next to it. */
export interface SourceTable { schema: "mimiciv_hosp" | "mimiciv_icu" | "mimiciv_derived"; table: string }

const DOC = "docs/DATA_REQUIREMENTS.md";
const list = (names: readonly string[], language: "zh" | "en"): string => names.join(language === "zh" ? "、" : ", ");
/** "hosp/omr", as the data check, the contract and the documentation name a table. */
const nameOf = (source: SourceTable): string => `${source.schema.replace(/^mimiciv_/u, "")}/${source.table}`;
let contractLoad: Promise<DataContract> | undefined;
/** The contract, read once and only when a message needs a table's content; a contract that cannot be read leaves the content out. */
const contractOf = async (contract?: DataContract): Promise<DataContract | undefined> => contract ?? await (contractLoad ??= loadDataContract()).catch(() => undefined);

/** Words for two copies of one table; the data check uses the same (table_duplicated). */
export const duplicateTableText = (table: string, found: readonly string[], original: string): BilingualText => ({
  zh: `数据包里有 ${found.length} 份 ${table}：${list(found, "zh")}。平台不知道该用哪一份。请只保留一份（PhysioNet 原版是 ${original}）。`,
  en: `The data file holds ${found.length} copies of ${table}: ${list(found, "en")}. The platform cannot tell which one to use. Keep only one (the PhysioNet original is ${original}).`,
});

/** How to rebuild the derived-variable layer of this archive, named as setup, Python and the data check name it (after the archive). */
export const rebuildDerivedLayerText = (archivePath: string): BilingualText => {
  const layer = basename(derivedArchivePath(archivePath));
  return {
    zh: `请复制安装指南里“一条命令完成安装”那一步的整条命令（含 BUILD_DERIVED=1）重新运行：它会自动重建 MIMIC 数据文件旁边的 ${layer}，旧文件改名保留。`,
    en: `Run the whole command of the guide's "Install with one command" step again (including BUILD_DERIVED=1): it rebuilds ${layer} next to the MIMIC data file by itself and keeps the old file under another name.`,
  };
};

/**
 * The one member that holds a source table, found as the data check finds it (mimic-archive.ts): `members` are the archive's for a
 * MIMIC-IV table and the derived layer's for a derived one. Throws a LocalDataError when the table is missing or there twice.
 */
export const sourceMember = async (archivePath: string, members: readonly string[], source: SourceTable, contract?: DataContract): Promise<string> => {
  if (source.schema === "mimiciv_derived") {
    const found = members.filter((member) => member === `derived/${source.table}.csv.gz`);
    if (found.length === 1) return found[0]!;
    const rebuild = rebuildDerivedLayerText(archivePath);
    throw new LocalDataError("derived_layer_stale",
      `衍生变量层 ${basename(derivedArchivePath(archivePath))} 里没有 derived/${source.table}.csv.gz，不完整，需要重建。${rebuild.zh}`,
      `The derived-variable layer ${basename(derivedArchivePath(archivePath))} has no derived/${source.table}.csv.gz: it is incomplete and needs to be built again. ${rebuild.en}`);
  }
  const module = source.schema.replace(/^mimiciv_/u, ""); const name = nameOf(source);
  const found = tableMembers(members, module, source.table);
  if (found.length === 1) return found[0]!;
  const loaded = await contractOf(contract);
  const original = `mimic-iv-${loaded?.data_version ?? "3.1"}/${name}.csv.gz`;
  if (found.length > 1) { const text = duplicateTableText(name, found, original); throw new LocalDataError("table_duplicated", text.zh, text.en); }
  const entry = loaded?.tables.find(({ module: tableModule, table }) => tableModule === module && table === source.table);
  const content = entry ? { zh: `（${entry.content.zh}）`, en: ` (${entry.content.en})` } : { zh: "", en: "" };
  const optional = entry?.requirement === "optional" && entry.without
    ? { zh: `这是一张可选的表：缺少它时，${entry.without.zh}，其余问题照常。`, en: `It is an optional table: without it, ${entry.without.en}; everything else works. ` }
    : { zh: "", en: "" };
  throw new LocalDataError("table_missing",
    `数据文件里没有 ${name}${content.zh}，这个问题要用到它，所以停下了。${optional.zh}要回答这个问题，请把这张表按原来的文件夹和文件名（PhysioNet 原版是 ${original}）放回 zip。说明见 ${DOC}。`,
    `${name}${content.en} is not in the data file, and this question needs it, so it stopped. ${optional.en}To answer this question, put the table back into the zip with its original folder and file name (the PhysioNet original is ${original}). See ${DOC}.`);
};

/**
 * Reads the header line of a source member (never a data row) and throws a LocalDataError naming the columns a question needs that
 * it lacks. `archivePath` is the MIMIC-IV archive; a derived table is read from the derived layer next to it.
 */
export const requireSourceColumns = async (archivePath: string, member: string, source: SourceTable, columns: readonly string[]): Promise<void> => {
  const derived = source.schema === "mimiciv_derived";
  const head = await readMemberHead(derived ? derivedArchivePath(archivePath) : archivePath, member);
  if (head.kind !== "line") {
    if (derived) { const rebuild = rebuildDerivedLayerText(archivePath); throw new LocalDataError("derived_layer_stale", `衍生变量层里的 ${member} 读不出来，需要重建。${rebuild.zh}`, `${member} in the derived-variable layer cannot be read; it needs to be built again. ${rebuild.en}`); }
    throw new LocalDataError("table_unreadable",
      `数据文件里的 ${member} 读不出来，这个问题要用到它，所以停下了。请重新启动工作台：启动时的数据检查会说明原因和处理方法（${DOC}）。`,
      `${member} in the data file cannot be read, and this question needs it, so it stopped. Start the workspace again: the data check at start says why and what to do (${DOC}).`);
  }
  const header = new Set(parseDelimited(head.line));
  const absent = [...new Set(columns)].filter((column) => !header.has(column));
  if (!absent.length) return;
  if (derived) {
    const rebuild = rebuildDerivedLayerText(archivePath);
    throw new LocalDataError("derived_layer_stale",
      `衍生变量层里的 ${member} 缺少这些列：${list(absent, "zh")}，是用旧版本建的，需要重建。${rebuild.zh}`,
      `${member} in the derived-variable layer lacks these columns: ${list(absent, "en")}. It was built by an older version and needs to be built again. ${rebuild.en}`);
  }
  throw new LocalDataError("columns_missing",
    `数据文件里的 ${member} 缺少这些列：${list(absent, "zh")}，这个问题要用到它们，所以停下了。平台按 PhysioNet 原版的列名读取（全部小写），请不要删除或改名任何列。请换回从 PhysioNet 下载的原版 ${nameOf(source)} 表。说明见 ${DOC}。`,
    `${member} in the data file lacks these columns: ${list(absent, "en")}. This question needs them, so it stopped. The platform reads the column names of the PhysioNet original (all lower case); do not remove or rename any column. Put back the original ${nameOf(source)} table from PhysioNet. See ${DOC}.`);
};
