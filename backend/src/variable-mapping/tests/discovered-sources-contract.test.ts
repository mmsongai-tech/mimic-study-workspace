import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadDataContract, tableName } from "../../clinical-data/index.js";
import {
  drugClassMapping, FileDrugClassRepository, SqliteVariableMappingRepository, VariableMappingDiscoveryService,
  type MimicTerminologyMatch, type VariableMappingRecord,
} from "../index.js";

// The data contract (config/data-contract/mimic-iv.json) must name every table and column a question reads. Mappings found while a
// question is planned (dictionary items, code sets, drug labels, drug classes) declare their own source columns, and those columns
// become the execution manifest's required columns: this test fails when a discovered mapping reads a column the contract (and so
// the data check and docs/DATA_REQUIREMENTS.md) does not list. Schema-catalog fields (any column of a table) are not listed one by
// one; the cohort runner checks their header before reading (clinical-data source-tables.ts).

const contract = await loadDataContract();
const byTable = new Map(contract.tables.map((table) => [table.table, table]));

/** Every dictionary kind the variable search returns, with the ICU table an item of d_items is recorded in. */
const matches: Array<MimicTerminologyMatch & { expected_table: string }> = [
  { dictionary: "d_icd_diagnoses", identifier: "A00", label: "Synthetic diagnosis", code_version: 10, expected_table: "diagnoses_icd" },
  { dictionary: "d_icd_procedures", identifier: "0A00", label: "Synthetic procedure", code_version: 10, expected_table: "procedures_icd" },
  { dictionary: "d_labitems", identifier: "1", label: "Synthetic laboratory item", category: "Chemistry", expected_table: "labevents" },
  ...(["chartevents", "inputevents", "outputevents", "procedureevents", "datetimeevents"] as const).map((table, index) => ({
    dictionary: "d_items" as const, identifier: String(10 + index), label: `Synthetic ${table} item`, category: "Synthetic", source_table: table,
    // A d_items entry of a table the search does not read from is looked up in chartevents.
    expected_table: table === "datetimeevents" ? "chartevents" : table,
  })),
  { dictionary: "prescriptions_drug", identifier: "Synthetic drug", label: "Synthetic drug", category: "Medication", source_table: "prescriptions", expected_table: "prescriptions" },
];

const covered = (mapping: VariableMappingRecord, where: string): string[] => mapping.sources.map((source) => {
  const entry = byTable.get(source.table);
  assert.ok(entry, `${where}: ${source.table} is not in the data contract`);
  assert.equal(`mimiciv_${entry.module}`, source.schema, `${where}: ${tableName(entry)}`);
  assert.equal(entry.requirement, "required", `${where}: ${tableName(entry)}`);
  assert.ok(entry.used_by.includes("questions"), `${where}: ${tableName(entry)} does not list questions`);
  const read = [...source.columns, ...(source.value_filters ?? []).map(({ column }) => column)];
  assert.deepEqual(read.filter((column) => !entry.columns.includes(column)), [], `${where}: ${tableName(entry)} does not require these columns`);
  return source.table;
});

test("every table and column a mapping found by the variable search reads is a required one of the contract", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "discovered-sources-")); context.after(() => rm(directory, { recursive: true, force: true }));
  for (const match of matches) {
    const mappings = new SqliteVariableMappingRepository(join(directory, `${match.identifier.replaceAll(" ", "_")}.sqlite`));
    try {
      const { expected_table, ...entry } = match;
      const discovery = new VariableMappingDiscoveryService({ mappings, terminology: { search: async () => [entry] }, now: () => "2026-11-12T00:00:00.000Z" });
      const role = match.dictionary === "prescriptions_drug" ? "exposure" : "covariate";
      const found = await discovery.search({ term: match.label, role, allow_live_search: true });
      assert.ok(found.candidates.length, `${match.dictionary} ${match.label}: no candidate`);
      const tables = found.candidates.flatMap(({ mapping }) => covered(mapping, `${match.dictionary} ${match.label}`));
      assert.ok(tables.includes(expected_table), `${match.dictionary} ${match.label}: read from ${tables.join(", ")}`);
    } finally { mappings.close(); }
  }
});

test("every table and column a drug-class mapping reads is a required one of the contract", async () => {
  const knowledge = await new FileDrugClassRepository(new URL("../../../../config/drug-classes/drug-classes.json", import.meta.url)).load();
  const drugClass = knowledge.classes[0]!; const ingredient = drugClass.ingredients[0]!;
  const mapping = drugClassMapping(knowledge, drugClass, drugClass.labels.en, [{ dictionary: "prescriptions_drug", identifier: ingredient, label: ingredient }], "2026-11-12T00:00:00.000Z");
  assert.ok(mapping, "the drug class built no mapping");
  assert.deepEqual(covered(mapping, drugClass.class_id), ["prescriptions"]);
});
