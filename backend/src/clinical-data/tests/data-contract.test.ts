import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { compileDefinition, type VariableDefinition } from "../../variable-definitions/index.js";
import { loadDataContract, tableName, type ContractTable, type DataUse } from "../index.js";
import { SCHEMA_COLUMNS } from "./synthetic-mimic-archive.js";

// The data contract (config/data-contract/mimic-iv.json) must cover everything the question workspace reads from the archive; these
// tests fail when a reader starts to use a table or column the contract (and so the data check and docs/DATA_REQUIREMENTS.md) does not
// name, or when the contract names something MIMIC-IV does not have.

const read = (path: string): string => readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8");
const contract = await loadDataContract();
const byTable = new Map(contract.tables.map((table) => [table.table, table]));
/** The contract table of a schema table name, with the uses and columns a reader needs. */
const covered = (table: string, use: DataUse, columns: readonly string[], where: string): void => {
  const entry = byTable.get(table);
  assert.ok(entry, `${where}: ${table} is not in the data contract`);
  assert.ok(entry.used_by.includes(use), `${where}: ${tableName(entry)} does not list ${use}`);
  const absent = columns.filter((column) => !entry.columns.includes(column));
  assert.deepEqual(absent, [], `${where}: ${tableName(entry)} does not require ${absent.join(", ")}`);
};

test("the contract names only tables and columns of the MIMIC-IV schema, and accounts for every table of it", () => {
  for (const table of contract.tables) {
    const schema = SCHEMA_COLUMNS.get(tableName(table));
    assert.ok(schema, `${tableName(table)} is not a MIMIC-IV table`);
    assert.deepEqual(table.columns.filter((column) => !schema.includes(column)), [], tableName(table));
  }
  const accounted = new Set([...contract.tables, ...contract.unused_tables].map(tableName));
  assert.deepEqual([...SCHEMA_COLUMNS.keys()].filter((table) => !accounted.has(table)), []);
  assert.ok(contract.tables.filter(({ requirement }) => requirement === "required").every((table) => table.columns.length > 0));
});

test("every table and column of the concept pack is a required one of the contract", () => {
  const pack = JSON.parse(read("config/mappings/mimic-iv-core.json")) as { mappings: Array<{ concept_id: string; sources: Array<{ schema: string; table: string; columns: string[]; dictionary_table?: string; value_filters?: Array<{ column: string }> }> }> };
  for (const mapping of pack.mappings) for (const source of mapping.sources) {
    if (source.schema === "mimiciv_derived") continue;
    covered(source.table, "questions", [...source.columns, ...(source.value_filters ?? []).map(({ column }) => column)], mapping.concept_id);
    assert.equal(byTable.get(source.table)!.requirement, "required", `${mapping.concept_id}: ${source.table}`);
    if (source.dictionary_table && source.dictionary_table !== "prescriptions_drug") covered(source.dictionary_table, "variable_search", [], mapping.concept_id);
  }
});

test("every table and column a variable definition compiles to is a required one of the contract", () => {
  const shared = readdirSync(new URL("../../../../config/variables/", import.meta.url)).filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(read(`config/variables/${name}`)) as VariableDefinition).filter(({ kind }) => kind !== "ratio" && kind !== "formula");
  const base = { schema_version: "1.0.0" as const, version: "1.0.0", status: "researcher_defined" as const, synonyms: [] as string[], meaning: "Synthetic definition for the contract test." };
  const synthetic: VariableDefinition[] = [
    ...(["labevents", "chartevents", "inputevents", "outputevents", "procedureevents"] as const).map((table) => ({ ...base, definition_id: `synthetic_${table}`, kind: "lab_or_chart" as const, labels: { en: table }, items: { table, item_ids: [1] } })),
    { ...base, definition_id: "synthetic_label_drug", kind: "drug", labels: { en: "drug" }, drug: { prescription_labels: ["Synthetic"] } },
    { ...base, definition_id: "synthetic_input_drug", kind: "drug", labels: { en: "drug" }, drug: { input_item_ids: [1] } },
    { ...base, definition_id: "synthetic_diagnosis", kind: "diagnosis", labels: { en: "diagnosis" }, diagnosis: { codes: [{ code: "A00", version: 10 }] } },
  ];
  for (const definition of [...shared, ...synthetic]) for (const source of compileDefinition(definition).sources) {
    covered(source.table, "questions", source.columns, definition.definition_id);
  }
});

test("every table and column the derived layer and the dictionary index read is in the contract with that use", () => {
  const derived = readdirSync(new URL("../../../../scripts/derived/", import.meta.url)).filter((name) => name.endsWith(".py")).map((name) => [name, read(`scripts/derived/${name}`)] as const);
  let calls = 0;
  for (const [name, text] of derived) {
    for (const match of text.matchAll(/read_table\(archive, "([a-z_]+)", usecols=\[([^\]]*)\]/gu)) {
      calls += 1; covered(match[1]!, "derived_layer", [...match[2]!.matchAll(/"([a-z_]+)"/gu)].map((column) => column[1]!), name);
    }
    // Table names given through a variable (a loop over tables) still appear as literals.
    for (const [table] of SCHEMA_COLUMNS) if (text.includes(`"${table.split("/")[1]}"`)) covered(table.split("/")[1]!, "derived_layer", [], name);
  }
  assert.ok(calls >= 10, "the read_table calls were not found; update this test with the scripts");
  const index = read("scripts/build-dictionary-index.py");
  const chunks = [...index.matchAll(/chunks\(zf, "([a-z_]+)", \[([^\]]*)\]\)/gu)]; const numeric = [...index.matchAll(/numeric_table\(zf, "([a-z_]+)", "([a-z_]+)", "([a-z_]+)", "([a-z_]+)", "([a-z_]+)"/gu)];
  assert.ok(chunks.length >= 1 && numeric.length >= 4, "the dictionary-index reads were not found; update this test with the script");
  for (const match of chunks) covered(match[1]!, "dictionary_index", [...match[2]!.matchAll(/"([a-z_]+)"/gu)].map((column) => column[1]!), "build-dictionary-index.py");
  for (const match of numeric) covered(match[1]!, "dictionary_index", match.slice(2, 6), "build-dictionary-index.py");
  // The dictionaries are read whole (label, fluid, category, linksto, long_title), the coded tables in a loop.
  covered("d_labitems", "dictionary_index", ["itemid", "label", "fluid", "category"], "build-dictionary-index.py");
  covered("d_items", "dictionary_index", ["itemid", "label", "category", "linksto"], "build-dictionary-index.py");
  for (const [table, dictionary] of [["diagnoses_icd", "d_icd_diagnoses"], ["procedures_icd", "d_icd_procedures"]] as const) {
    assert.ok(index.includes(`("${table}", "${dictionary}"`), table);
    covered(table, "dictionary_index", ["hadm_id", "icd_code", "icd_version"], "build-dictionary-index.py");
    covered(dictionary, "dictionary_index", ["icd_code", "icd_version", "long_title"], "build-dictionary-index.py");
  }
});

test("every dictionary the variable search reads is in the contract with its columns", () => {
  const client = read("backend/src/variable-mapping/local-archive-mimic-terminology-search-client.ts");
  const entries = [...client.matchAll(/module: "(hosp|icu)", table: "([a-z_]+)", id: "([a-z_]+)", label: "([a-z_]+)"(?:, version: "([a-z_]+)")?/gu)];
  assert.equal(entries.length, 5);
  for (const [, module, table, ...columns] of entries) {
    covered(table!, "variable_search", columns.filter((column): column is string => Boolean(column)), "variable search");
    assert.equal(byTable.get(table!)!.module, module);
  }
});

test("docs/DATA_REQUIREMENTS.md names every table of the contract and every required column", () => {
  const doc = read("docs/DATA_REQUIREMENTS.md");
  const missing = (table: ContractTable): string[] => [tableName(table), ...table.columns].filter((name) => !doc.includes(name));
  for (const table of contract.tables) assert.deepEqual(missing(table), [], tableName(table));
  for (const table of contract.unused_tables) assert.ok(doc.includes(tableName(table)), tableName(table));
});
