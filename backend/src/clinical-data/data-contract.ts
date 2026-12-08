import { readFile } from "node:fs/promises";

/**
 * The data contract: which MIMIC-IV tables and columns the question workspace reads from the archive, declared once in
 * config/data-contract/mimic-iv.json. The data check (data-check.ts) holds an archive against it; scripts/mimic_archive.py reads the
 * same file to find the tables of the Python steps (derived layer, dictionary index). Names only: no data values, counts or sizes.
 */
export type DataUse = "questions" | "variable_search" | "derived_layer" | "dictionary_index";
export interface BilingualText { zh: string; en: string }

export interface ContractTable {
  /** The MIMIC-IV module folder: hosp or icu. */
  module: "hosp" | "icu";
  table: string;
  /** Required: the workspace or its install cannot run without it. Optional: only questions that name one of its fields stop. */
  requirement: "required" | "optional";
  /** Columns that must be in the header line, exactly as named by PhysioNet. Empty for optional tables (no column is needed by everyone). */
  columns: string[];
  used_by: DataUse[];
  content: BilingualText;
  /** Optional tables: what stops working without it. */
  without?: BilingualText;
}

export interface DataContract {
  schema_version: "1.0.0";
  contract_version: string;
  /** The MIMIC-IV version the platform is built and checked on (the PhysioNet folder mimic-iv-<data_version>/). */
  data_version: string;
  provenance: string;
  uses: Record<DataUse, BilingualText>;
  tables: ContractTable[];
  /** Tables of the MIMIC-IV schema that nothing reads; listed so every table of the schema is accounted for. */
  unused_tables: Array<{ module: "hosp" | "icu"; table: string; reason: string }>;
}

/** "hosp/labevents": how messages, the derived layer and the documentation name a table. */
export const tableName = (table: Pick<ContractTable, "module" | "table">): string => `${table.module}/${table.table}`;

export const DATA_CONTRACT_FILE = new URL("../../../config/data-contract/mimic-iv.json", import.meta.url);

const USES = new Set<DataUse>(["questions", "variable_search", "derived_layer", "dictionary_index"]);
const text = (value: unknown): value is BilingualText => Boolean(value) && typeof (value as BilingualText).zh === "string" && typeof (value as BilingualText).en === "string";

/** Reads and checks the contract; throws on a file that does not have the documented form. */
export const loadDataContract = async (file: URL = DATA_CONTRACT_FILE): Promise<DataContract> => {
  const parsed = JSON.parse(await readFile(file, "utf8")) as DataContract;
  const problems: string[] = [];
  if (parsed.schema_version !== "1.0.0") problems.push("schema_version");
  if (typeof parsed.data_version !== "string" || !/^\d+(\.\d+)+$/u.test(parsed.data_version)) problems.push("data_version");
  if (![...USES].every((use) => text(parsed.uses?.[use]))) problems.push("uses");
  if (!Array.isArray(parsed.tables) || !parsed.tables.length) problems.push("tables");
  const seen = new Set<string>();
  for (const table of parsed.tables ?? []) {
    const name = tableName(table);
    if (!["hosp", "icu"].includes(table.module) || !/^[a-z_]+$/u.test(table.table) || seen.has(name)) problems.push(`table ${name}`);
    seen.add(name);
    if (!["required", "optional"].includes(table.requirement) || !Array.isArray(table.columns) || !table.columns.every((column) => /^[a-z_0-9]+$/u.test(column))) problems.push(`${name}: requirement or columns`);
    if (table.requirement === "required" && !table.columns.length) problems.push(`${name}: a required table names its columns`);
    if (!Array.isArray(table.used_by) || !table.used_by.length || !table.used_by.every((use) => USES.has(use))) problems.push(`${name}: used_by`);
    if (!text(table.content) || (table.requirement === "optional" && !text(table.without))) problems.push(`${name}: content or without`);
  }
  for (const table of parsed.unused_tables ?? []) if (seen.has(tableName(table))) problems.push(`${tableName(table)} is both used and unused`);
  if (problems.length) throw new Error(`The data contract ${file.pathname} has an unsupported form: ${problems.join("; ")}.`);
  return parsed;
};
