import assert from "node:assert/strict";
import test from "node:test";
import { LocalDataError } from "../../clinical-data/index.js";
import type { ClinicalDatabaseCatalog } from "../../clinical-database/index.js";
import type { StudyVariableMappingReview, VariableMappingRecord } from "../../variable-mapping/index.js";
import { buildFrames, type FrameExtraction } from "../../study-framing/index.js";
import { RStudyMethodExecutor } from "../../study-analysis/index.js";
import { resolveBackendRuntimeConfig } from "../../runtime/index.js";
import { lockQuestionPlan, QuestionPipelineService } from "../index.js";

// The rewriting is tested on a scope that refuses effect modification, as pilot 1 did; from pilot 2 effect modification is
// allowed by default and only dose-response and mediation are rewritten (runtime-config).
const REFUSING_SCOPE = resolveBackendRuntimeConfig().question_scope.allowed_study_types.filter((type) => type !== "effect_modification");

// A plan stopped by a problem in the local data (a table or column missing: clinical-data source-tables.ts) carries the problem in
// each report language, Chinese in the Chinese report and English in the English one, instead of one mixed technical message.
// Synthetic frames and mappings only, no patient data.
const catalog: ClinicalDatabaseCatalog = { schema_version: "1.0.0", data_model: "MIMIC-IV", source_service: "local", inspected_at: "2026-11-12T00:00:00.000Z", relation_count: 1, column_count: 5, relations: [
  { schema: "mimiciv_hosp", name: "admissions", relation_type: "table", columns: ["subject_id", "hadm_id", "admittime", "hospital_expire_flag", "exposed"].map((name) => ({ name, data_type: "text", nullable: false })) },
] };
const record = (id: string, columns: string[], value_type: VariableMappingRecord["value_type"], category: VariableMappingRecord["category"]): VariableMappingRecord => ({ schema_version: "1.0.0", mapping_id: id, concept_id: id, mapping_version: "1", labels: { en: id }, synonyms: [], category, value_type, definition: { summary: id, temporal_rule: "At admission", value_rule: "Source value", missingness_rule: "Exclude missing" }, sources: [{ kind: "direct_field", schema: "mimiciv_hosp", table: "admissions", columns }], status: "validated", provenance: "team_validation", evidence: {}, created_at: "2026-11-12T00:00:00.000Z", updated_at: "2026-11-12T00:00:00.000Z" });
const resolved = (role: StudyVariableMappingReview["variables"][number]["role"], mapping: VariableMappingRecord): StudyVariableMappingReview["variables"][number] => ({ schema_version: "1.0.0", requested_term: mapping.labels.en, role, status: "resolved", candidates: [{ candidate_id: mapping.mapping_id, requested_term: mapping.labels.en, normalized_term: mapping.labels.en, role, mapping, match_basis: ["validated_mapping"], confidence: "high", requires_clinician_confirmation: false, explanation: "validated" }] });
const review: StudyVariableMappingReview = { schema_version: "1.0.0", status: "ready", summary: { resolved: 4, needs_confirmation: 0, unmapped: 0 }, verification_available: true, variables: [
  { ...resolved("population", record("Hospitalized patient", ["subject_id", "hadm_id"], "categorical", "encounter")), condition_id: "population.target", semantic_condition: { condition_id: "population.target", source_text: "住院患者", kind: "concept" as const, concept: "Hospitalized patient", assertion: "present" as const } },
  resolved("index_time", record("hospital admission", ["subject_id", "hadm_id", "admittime"], "categorical", "encounter")),
  resolved("exposure", record("Drug", ["subject_id", "hadm_id", "exposed"], "binary", "medication")),
  resolved("outcome", record("Death", ["subject_id", "hadm_id", "hospital_expire_flag"], "binary", "outcome")),
] };
const extraction: FrameExtraction = { goal: "evaluate_treatment", outcome_kind: "event", dose_question: false, population: "住院患者", exposure: "某药", exposure_categories: [], comparator: "不用某药", outcomes: ["死亡"], composite_outcome: "", modifiers: [], mediators: [], predictors: [], time_window: "" };

test("a plan stopped by a missing table or column says so in each report language", async () => {
  const question = "住院患者使用某药与不用某药的死亡差异";
  const frames = buildFrames({ question, sub_question: question, first_id: 1, extraction });
  const problem = new LocalDataError("columns_missing", "数据文件里的 hosp/admissions.csv.gz 缺少这些列：exposed。", "hosp/admissions.csv.gz in the data file lacks these columns: exposed.");
  const service = new QuestionPipelineService({
    framing: { frame: async () => ({ frame_set: { schema_version: "1.0.0", original_question: question, frames: structuredClone(frames) }, audits: [] }) }, model: "test-model", data_source: { id: "simulated", version: "test" },
    catalog, archive_path: "/unused.zip", mapping: { assess: async () => review }, runner: { run: async () => { throw problem; } }, executor: new RStudyMethodExecutor({ timeout_ms: 1_000 }), output_dir: "/unused",
    allowed_study_types: REFUSING_SCOPE,
  });
  const draft = await service.draft(question);
  assert.ok(draft.plans.some(({ status }) => status === "ready"));
  const result = await service.runLocked(lockQuestionPlan(draft, {}, "user"));
  const failed = result.plans.filter(({ status }) => status === "failed");
  assert.ok(failed.length > 0);
  for (const plan of failed) assert.deepEqual(plan.blockers[0]!.message, { zh: problem.zh, en: problem.en });
});
