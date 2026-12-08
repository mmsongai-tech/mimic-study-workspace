import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { LocalDataError } from "../../clinical-data/index.js";
import { LocalArchiveMappingEvidenceProfiler, type VariableMappingRecord } from "../index.js";

const gzipAsync = promisify(gzip);

test("profiles only aggregate evidence for frozen dictionary identifiers", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "mapping-profile-")); context.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "unknown-release", "hosp"); await mkdir(directory, { recursive: true });
  const rows = ["subject_id,hadm_id,itemid,valuenum,valueuom", ...Array.from({ length: 25 }, (_, index) => `${index},${index},50813,${index + 1},mmol/L`), "99,99,99999,999,mg/dL"].join("\n");
  await writeFile(join(directory, "labevents.csv.gz"), await gzipAsync(`${rows}\n`));
  const archive = join(root, "mimic.zip"); assert.equal(spawnSync("zip", ["-q", "-r", archive, "unknown-release"], { cwd: root }).status, 0);
  const mapping: VariableMappingRecord = { schema_version: "1.0.0", mapping_id: "lactate", concept_id: "lactate", mapping_version: "1", labels: { en: "Lactate" }, synonyms: [], category: "laboratory", value_type: "continuous", definition: { summary: "Lactate", temporal_rule: "window", value_rule: "recorded", missingness_rule: "missing" }, sources: [{ kind: "dictionary_item", schema: "mimiciv_hosp", table: "labevents", columns: ["subject_id","hadm_id","itemid","valuenum","valueuom"], dictionary_table: "d_labitems", item_ids: [50813] }], status: "database_verified", provenance: "realtime_discovery", evidence: {}, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" };
  const profile = await new LocalArchiveMappingEvidenceProfiler(archive, () => "2026-09-08T00:00:00.000Z").profile(mapping);
  assert.equal(profile.matched_record_count, 25); assert.equal(profile.numeric?.minimum, 1); assert.equal(profile.numeric?.maximum, 25);
  assert.deepEqual(profile.units, [{ value: "mmol/L", count: 25 }]); assert.equal(profile.top_values.length, 0);
  assert.doesNotMatch(JSON.stringify(profile), /subject_id|hadm_id/u);
  await assert.rejects(new LocalArchiveMappingEvidenceProfiler(archive, () => "2026-09-08T00:00:00.000Z", 1).profile(mapping), /scan budget/u);

  const cacheDirectory=join(root,"cache");
  const persisted=await new LocalArchiveMappingEvidenceProfiler(archive,{now:()=>"2026-09-08T00:00:00.000Z",cacheDirectory}).profile(mapping);
  const reused=await new LocalArchiveMappingEvidenceProfiler(archive,{cacheDirectory,maxOnlineScanBytes:1}).profile(mapping);
  assert.deepEqual(reused,persisted);
});

test("a missing table or a missing column the profile reads is said in plain words, not reported as no matching records", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "mapping-profile-header-")); context.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "mimic-iv-3.1", "hosp"); await mkdir(directory, { recursive: true });
  // The renamed column of a filter (drug → Drug) used to match no record at all, which reads as "no matching local records".
  await writeFile(join(directory, "prescriptions.csv.gz"), await gzipAsync("subject_id,hadm_id,Drug\n1,10,Heparin\n"));
  const archive = join(root, "mimic.zip"); assert.equal(spawnSync("zip", ["-q", "-r", archive, "mimic-iv-3.1"], { cwd: root }).status, 0);
  const record = (table: string, columns: string[], filter: { column: string; values: string[] }): VariableMappingRecord => ({ schema_version: "1.0.0", mapping_id: `${table}-${filter.column}`, concept_id: table, mapping_version: "1", labels: { en: table }, synonyms: [], category: "medication", value_type: "binary", definition: { summary: table, temporal_rule: "window", value_rule: "recorded", missingness_rule: "missing" }, sources: [{ kind: "medication_label", schema: "mimiciv_hosp", table, columns, value_filters: [filter] }], status: "database_verified", provenance: "realtime_discovery", evidence: {}, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" });
  const heparin = record("prescriptions", ["subject_id", "hadm_id", "drug"], { column: "drug", values: ["Heparin"] });
  const profiler = new LocalArchiveMappingEvidenceProfiler(archive, () => "2026-11-12T00:00:00.000Z");
  await assert.rejects(profiler.profile(heparin), (error: unknown) => error instanceof LocalDataError && error.code === "columns_missing" && error.zh.startsWith("数据文件里的 mimic-iv-3.1/hosp/prescriptions.csv.gz 缺少这些列：drug，") && /lacks these columns: drug\./u.test(error.en));
  await assert.rejects(profiler.profile(record("emar", ["subject_id", "hadm_id", "medication"], { column: "medication", values: ["Heparin"] })),
    (error: unknown) => error instanceof LocalDataError && error.code === "table_missing" && error.zh.startsWith("数据文件里没有 hosp/emar（电子给药记录）") && error.zh.includes("这是一张可选的表"));
  // With a schema catalog, a column the catalog does not list for the table is the mapping's business (the manifest stops it), not the data's.
  const catalog = { relations: [{ schema: "mimiciv_hosp" as const, name: "prescriptions", relation_type: "table" as const, columns: ["subject_id", "hadm_id"].map((name) => ({ name, data_type: "text", nullable: false })) }] };
  const profile = await new LocalArchiveMappingEvidenceProfiler(archive, { now: () => "2026-11-12T00:00:00.000Z", catalog }).profile(heparin);
  assert.equal(profile.matched_record_count, 0);
});
