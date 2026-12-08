import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ClinicalDatabaseCatalog } from "../../clinical-database/index.js";
import { lockQuestionPlan, openQuestions, QuestionPipelineService, type PlanExecutionDependencies, type QuestionPipelineDependencies } from "../../question-pipeline/index.js";
import { RStudyMethodExecutor } from "../../study-analysis/index.js";
import { buildFrames, type FrameExtraction, type StudyFrameSet } from "../../study-framing/index.js";
import { buildReportDocument, type ReportDocument } from "../../study-report/index.js";
import type { StudyVariableMappingReview, VariableMappingRecord } from "../../variable-mapping/index.js";
import { broaderAssumption } from "../index.js";

// Synthetic fixtures: a fake archive catalog, validated direct-field mappings and simulated rows; nothing comes from MIMIC data.
const catalog: ClinicalDatabaseCatalog = { schema_version: "1.0.0", data_model: "MIMIC-IV", source_service: "local", inspected_at: "2026-11-11T00:00:00.000Z", relation_count: 2, column_count: 7, relations: [
  { schema: "mimiciv_hosp", name: "admissions", relation_type: "table", columns: ["subject_id", "hadm_id", "admittime", "hospital_expire_flag", "exposed"].map((name) => ({ name, data_type: "text", nullable: false })) },
  { schema: "mimiciv_hosp", name: "patients", relation_type: "table", columns: ["subject_id", "anchor_age", "gender"].map((name) => ({ name, data_type: "text", nullable: false })) },
] };
const record = (id: string, table: string, columns: string[], value_type: VariableMappingRecord["value_type"], category: VariableMappingRecord["category"]): VariableMappingRecord => ({ schema_version: "1.0.0", mapping_id: id, concept_id: id, mapping_version: "1", labels: { en: id }, synonyms: [], category, value_type, definition: { summary: id, temporal_rule: "At admission", value_rule: "Source value", missingness_rule: "Exclude missing" }, sources: [{ kind: "direct_field", schema: "mimiciv_hosp", table, columns }], status: "validated", provenance: "team_validation", evidence: {}, created_at: "2026-11-11T00:00:00.000Z", updated_at: "2026-11-11T00:00:00.000Z" });
type Variable = StudyVariableMappingReview["variables"][number];
const resolved = (role: Variable["role"], mapping: VariableMappingRecord): Variable => ({ schema_version: "1.0.0", requested_term: mapping.labels.en, role, status: "resolved", candidates: [{ candidate_id: mapping.mapping_id, requested_term: mapping.labels.en, normalized_term: mapping.labels.en, role, mapping, match_basis: ["validated_mapping"], confidence: "high", requires_clinician_confirmation: false, explanation: "validated" }] });
const population = record("Hospitalized patient", "admissions", ["subject_id", "hadm_id"], "categorical", "encounter");
population.evidence.data_profile = { source_id: "mimiciv_hosp.admissions", matched_record_count: 600, missing_value_count: 0, distinct_value_count: 600, units: [], top_values: [], profiled_at: "2026-11-11T00:00:00.000Z" };
const readyVariables: Variable[] = [
  { ...resolved("population", population), condition_id: "population.target", semantic_condition: { condition_id: "population.target", source_text: "住院患者", kind: "concept", concept: "Hospitalized patient", assertion: "present" } },
  resolved("index_time", record("hospital admission", "admissions", ["subject_id", "hadm_id", "admittime"], "categorical", "encounter")),
  resolved("exposure", record("Drug", "admissions", ["subject_id", "hadm_id", "exposed"], "binary", "medication")),
  resolved("outcome", record("Death", "admissions", ["subject_id", "hadm_id", "hospital_expire_flag"], "binary", "outcome")),
  resolved("covariate", record("Age", "patients", ["subject_id", "anchor_age"], "continuous", "demographic")),
  resolved("covariate", record("Sex", "patients", ["subject_id", "gender"], "categorical", "demographic")),
];
/**
 * The exposure as the mapping service now returns it when the concept found does not carry the researcher's qualifier: it needs
 * confirmation, its reason names the words, and the recorded gap says whether the broader concept is the default reading.
 */
const withGap = (written: string, uncovered: string[], defaultReading: boolean): StudyVariableMappingReview => ({ schema_version: "1.0.0", status: "needs_confirmation", verification_available: true, summary: { resolved: 5, needs_confirmation: 1, unmapped: 0 },
  variables: readyVariables.map((variable) => variable.role !== "exposure" ? variable : { ...variable, status: "needs_confirmation" as const,
    reason: `“${written}” was matched to “Drug”, which does not carry: ${uncovered.join(", ")}. The matched concept is broader than, or only a part of, what was asked.`,
    candidates: variable.candidates.map((candidate) => ({ ...candidate, requires_clinician_confirmation: true })),
    qualifier_gap: { written, concept: "Drug", uncovered, basis: ["words" as const], ...(defaultReading ? { default_reading: "broader" as const } : {}) } }) });

const rows = (n: number): Array<{ analysis_id: string } & Record<string, unknown>> => {
  let seed = 11; const random = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  return Array.from({ length: n }, (_, index) => { const age = 50 + Math.floor(40 * random()); const exposed = random() < 0.3 + 0.004 * (age - 50); return { analysis_id: String(index), exposure: exposed, outcome: random() < 0.1 + 0.003 * (age - 50) - 0.04 * Number(exposed), covariate_0: age, covariate_1: random() < 0.5 ? "M" : "F" }; });
};
const runner = { run: async () => ({ rows: rows(600), columns: [
  { column: "exposure", role: "exposure" as const, requested_label: "Drug", mapping_id: "Drug", value_type: "binary" as const },
  { column: "outcome", role: "outcome" as const, requested_label: "Death", mapping_id: "Death", value_type: "binary" as const },
  { column: "covariate_0", role: "covariate" as const, requested_label: "Age", mapping_id: "Age", value_type: "continuous" as const },
  { column: "covariate_1", role: "covariate" as const, requested_label: "Sex", mapping_id: "Sex", value_type: "categorical" as const },
], quality: { source_rows: {}, analysis_units: 600, complete_rows: 600, excluded_rows: 0, exclusion_reasons: {} }, cohort_integrity_id: "sha256:simulated" }) };
const extraction = (overrides: Partial<FrameExtraction>): FrameExtraction => ({ goal: "evaluate_treatment", outcome_kind: "event", dose_question: false, population: "", exposure: "", exposure_categories: [], comparator: "", outcomes: [], composite_outcome: "", modifiers: [], mediators: [], predictors: [], time_window: "", ...overrides });

const question = "住院患者皮下注射某药与不用某药的死亡差异";
const frameSet: StudyFrameSet = { schema_version: "1.0.0", original_question: question, frames: buildFrames({ question, sub_question: question, first_id: 1, extraction: extraction({ population: "住院患者", exposure: "皮下注射某药", comparator: "不用某药", outcomes: ["死亡"] }) }) };
const service = (assess: PlanExecutionDependencies["mapping"]["assess"], output: string, proposal?: QuestionPipelineDependencies["mapping_proposal"]) => new QuestionPipelineService({
  framing: { frame: async () => ({ frame_set: structuredClone(frameSet), audits: [] }) }, model: "test-model", data_source: { id: "simulated", version: "test" },
  catalog, archive_path: "/unused.zip", mapping: { assess }, runner, executor: new RStudyMethodExecutor({ timeout_ms: 120_000 }), output_dir: output,
  ...(proposal ? { mapping_proposal: proposal } : {}),
});
const reportItems = (document: ReportDocument): string[] => document.blocks.flatMap((block) => block.kind === "list" ? block.items : block.kind === "paragraph" ? [block.text] : []);
// The accepted variable resolves to the same mapping (preparePlan), so the review once accepted is the ready one.
const assessWith = (gap: StudyVariableMappingReview) => async () => gap;

test("a partly matched variable is asked, never taken by default; the accepted broader reading reaches the run and both report languages", { timeout: 300_000 }, async () => {
  const output = await mkdtemp(join(tmpdir(), "qualifier-widening-"));
  try {
    const gap = withGap("皮下注射某药", ["皮下"], true);
    // Nobody chose: the plan waits for the researcher. The broader concept is only the recommended answer.
    const asked = await service(assessWith(gap), output).draft(question);
    assert.equal(asked.plans[0]!.status, "blocked");
    const clarification = asked.mapping_clarifications![0]!;
    assert.deepEqual(clarification.options.map(({ option_id }) => option_id), ["broader", "stop"]);
    assert.equal(clarification.default_option, "broader", "the broader concept is marked as the recommended answer");
    assert.equal(clarification.chosen, undefined, "it is not taken silently");
    assert.equal(clarification.written, "皮下注射某药");
    assert.deepEqual(openQuestions(asked).map(({ kind, text }) => ({ kind, text })), [{ kind: "mapping", text: "皮下注射某药" }]);
    assert.ok(!asked.plans[0]!.plan.study_spec.assumptions?.some((sentence) => sentence.includes("没有找到包含")), "nothing is stated as analysed before it is chosen");

    // The researcher accepts the broader concept: the plan is ready, says who chose, and has no open question left.
    const draft = await service(assessWith(gap), output).draft(question, { accept: ["exposure|drug"] });
    const plan = draft.plans[0]!;
    assert.equal(plan.status, "ready", JSON.stringify(plan.blocked_outcome?.blockers));
    assert.deepEqual(draft.mapping_clarifications![0]!.chosen, { option_id: "broader", by: "user" });
    assert.deepEqual(openQuestions(draft), []);
    const statement = plan.plan.study_spec.assumptions?.find((sentence) => sentence.includes("没有找到包含"));
    assert.equal(statement, "「皮下注射某药」没有找到包含「皮下」的编码，按更宽的「Drug」分析，结果描述的是更宽的范围（研究者选择）。 No code carries “皮下” of “皮下注射某药”; analysed as the broader “Drug”, so the result describes the broader group (chosen by the researcher).");

    // The answered plan runs by itself (automatic confirmation) and keeps the statement in both report languages.
    const result = await service(assessWith(gap), output).runLocked(lockQuestionPlan(draft, {}, "automatic", undefined, { allow_unrunnable: true }));
    assert.equal(result.plans[0]!.status, "completed");
    assert.ok(result.plans[0]!.study_spec.assumptions?.includes(statement!), "the run carries the statement into its result");
    const zh = reportItems(buildReportDocument(result, "zh")); const en = reportItems(buildReportDocument(result, "en"));
    assert.ok(zh.includes("「皮下注射某药」没有找到包含「皮下」的编码，按更宽的「Drug」分析，结果描述的是更宽的范围（研究者选择）。"), "the Chinese report states it in Chinese");
    assert.ok(en.includes("No code carries “皮下” of “皮下注射某药”; analysed as the broader “Drug”, so the result describes the broader group (chosen by the researcher)."), "the English report states it in English");
    assert.ok(!zh.some((item) => item.includes("No code carries")) && !en.some((item) => item.includes("没有找到包含")), "each report keeps to its own language");
  } finally { await rm(output, { recursive: true, force: true }); }
});

test("the researcher's own choice is recorded as theirs, a definition stays first for a test policy, and a gap the mapping could not resolve still stops", async () => {
  const output = await mkdtemp(join(tmpdir(), "qualifier-widening-"));
  try {
    const gap = withGap("subcutaneous drug", ["subcutaneous"], true);
    const accepted = await service(assessWith(gap), output).draft(question, { accept: ["exposure|drug"] });
    assert.deepEqual(accepted.mapping_clarifications![0]!.chosen, { option_id: "broader", by: "user" });
    assert.ok(accepted.plans[0]!.plan.study_spec.assumptions?.includes(broaderAssumption({ term: "Drug", written: "subcutaneous drug", candidate: "Drug", uncovered: ["subcutaneous"], chosen: { option_id: "broader", by: "user" } })));
    assert.match(accepted.plans[0]!.plan.study_spec.assumptions!.find((sentence) => sentence.includes("No code carries"))!, /（研究者选择）。 No code carries “subcutaneous” of “subcutaneous drug”; .+ \(chosen by the researcher\)\.$/u);

    // A batch-test policy still prefers a definition drafted from the dictionary, drafted for the words the researcher wrote.
    const proposed: string[] = []; let defined = 0;
    const proposal = { propose: async (term: string) => { proposed.push(term); return { definition: { schema_version: "1.0.0", definition_id: "subcutaneous_drug", version: "1.0.0", kind: "drug", labels: { en: term }, synonyms: [], meaning: "m", status: "researcher_defined", drug: { prescription_labels: ["Testdrug SC"] } }, facts: { codes: 1, admissions: 300, rows: 300 } } as never; }, define: async () => { defined += 1; } };
    // Once the definition is saved the mapping finds it, so the variable resolves with nothing left over.
    const ready: StudyVariableMappingReview = { schema_version: "1.0.0", status: "ready", verification_available: true, summary: { resolved: 6, needs_confirmation: 0, unmapped: 0 }, variables: readyVariables };
    const first = await service(async () => defined ? ready : gap, output, proposal as never).draft(question, { clarify: "first" });
    assert.deepEqual(proposed, ["subcutaneous drug"], "the definition is drafted for what the researcher wrote, not the shortened concept");
    assert.equal(first.mapping_clarifications![0]!.chosen?.option_id, "define"); assert.equal(defined, 1);
    assert.ok(first.plans[0]!.plan.study_spec.assumptions?.some((sentence) => /^「subcutaneous drug」按平台从字典草拟的定义分析：.+ “subcutaneous drug” is defined as 1 dictionary entries that carry it/u.test(sentence)));

    // A concept that needs confirmation for its own reasons is not taken by default: the plan stops and the ways on are offered.
    const unresolved = await service(assessWith(withGap("subcutaneous drug", ["subcutaneous"], false)), output).draft(question);
    assert.equal(unresolved.plans[0]!.status, "blocked");
    assert.equal(unresolved.mapping_clarifications![0]!.chosen, undefined);
    assert.equal(unresolved.mapping_clarifications![0]!.default_option, undefined);
  } finally { await rm(output, { recursive: true, force: true }); }
});
