import assert from "node:assert/strict";
import test from "node:test";
import type { ClinicalDatabaseCatalog } from "../../clinical-database/index.js";
import type { StudyVariableMappingReview, VariableMappingRecord } from "../../variable-mapping/index.js";
import { listStudyConditions, type StudySpec } from "../../research-design/index.js";
import { buildFrames, type FrameExtraction, type FramingAim, type StudyFrame } from "../../study-framing/index.js";
import { RStudyMethodExecutor } from "../../study-analysis/index.js";
import { resolveBackendRuntimeConfig } from "../../runtime/index.js";
import { addNearestAnswerable, lockQuestionPlan, QuestionPipelineService, type FrameAssessor } from "../index.js";

// A question whose aims are all of excluded kinds is no longer a dead end: each refused aim is rewritten into the nearest aims
// of supported kinds, which take the same answerability, compilation and mapping steps as any aim, and the user confirms them.
// Synthetic frames and mappings only (fresh wording, no client question), no patient data.
const catalog: ClinicalDatabaseCatalog = { schema_version: "1.0.0", data_model: "MIMIC-IV", source_service: "local", inspected_at: "2026-11-11T00:00:00.000Z", relation_count: 2, column_count: 8, relations: [
  { schema: "mimiciv_hosp", name: "admissions", relation_type: "table", columns: ["subject_id", "hadm_id", "admittime", "hospital_expire_flag", "exposed"].map((name) => ({ name, data_type: "text", nullable: false })) },
  { schema: "mimiciv_hosp", name: "patients", relation_type: "table", columns: ["subject_id", "anchor_age", "gender"].map((name) => ({ name, data_type: "text", nullable: false })) },
] };
const record = (id: string, table: string, columns: string[], value_type: VariableMappingRecord["value_type"], category: VariableMappingRecord["category"] = "outcome"): VariableMappingRecord => ({ schema_version: "1.0.0", mapping_id: id, concept_id: id, mapping_version: "1", labels: { en: id }, synonyms: [], category, value_type, definition: { summary: id, temporal_rule: "At admission", value_rule: "Source value", missingness_rule: "Exclude missing" }, sources: [{ kind: "direct_field", schema: "mimiciv_hosp", table, columns }], status: "validated", provenance: "team_validation", evidence: {}, created_at: "2026-11-11T00:00:00.000Z", updated_at: "2026-11-11T00:00:00.000Z" });
const resolved = (role: StudyVariableMappingReview["variables"][number]["role"], mapping: VariableMappingRecord): StudyVariableMappingReview["variables"][number] => ({ schema_version: "1.0.0", requested_term: mapping.labels.en, role, status: "resolved", candidates: [{ candidate_id: mapping.mapping_id, requested_term: mapping.labels.en, normalized_term: mapping.labels.en, role, mapping, match_basis: ["validated_mapping"], confidence: "high", requires_clinician_confirmation: false, explanation: "validated" }] });
const review: StudyVariableMappingReview = { schema_version: "1.0.0", status: "ready", summary: { resolved: 6, needs_confirmation: 0, unmapped: 0 }, verification_available: true, variables: [
  { ...resolved("population", record("Kidney disease", "admissions", ["subject_id", "hadm_id"], "categorical", "encounter")), condition_id: "population.target", semantic_condition: { condition_id: "population.target", source_text: "慢性肾病患者", kind: "concept" as const, concept: "Kidney disease", assertion: "present" as const } },
  resolved("index_time", record("hospital admission", "admissions", ["subject_id", "hadm_id", "admittime"], "categorical", "encounter")),
  resolved("exposure", record("Drug", "admissions", ["subject_id", "hadm_id", "exposed"], "binary", "medication")),
  resolved("outcome", record("Death", "admissions", ["subject_id", "hadm_id", "hospital_expire_flag"], "binary")),
  resolved("covariate", record("Age", "patients", ["subject_id", "anchor_age"], "continuous", "demographic")),
  resolved("covariate", record("Sex", "patients", ["subject_id", "gender"], "categorical", "demographic")),
] };
/** The synthetic mapping, plus the sex of a subgroup mapped like any population condition. */
const reviewFor = (spec: StudySpec): StudyVariableMappingReview => {
  const subgroup = listStudyConditions(spec.population?.criteria ?? { condition_id: "none", source_text: "", kind: "all", operands: [] }).find(({ condition_id }) => condition_id === "population.subgroup");
  if (!subgroup) return review;
  // A category comparison is checked against an aggregate profile of the column (synthetic counts).
  const sex = { ...record("Sex", "patients", ["subject_id", "gender"], "categorical", "demographic"), evidence: { data_profile: { source_id: "mimiciv_hosp.patients.gender", matched_record_count: 10, missing_value_count: 0, distinct_value_count: 2, units: [], top_values: [{ value: "F", count: 5 }, { value: "M", count: 5 }], profiled_at: "2026-11-11T00:00:00.000Z" } } };
  return { ...review, variables: [...review.variables, { ...resolved("population", sex), condition_id: subgroup.condition_id, semantic_condition: subgroup }] };
};
const extraction = (overrides: Partial<FrameExtraction>): FrameExtraction => ({ goal: "evaluate_treatment", outcome_kind: "event", dose_question: false, population: "慢性肾病患者", exposure: "某药", exposure_categories: [], comparator: "不用某药", outcomes: ["死亡"], composite_outcome: "", modifiers: [], mediators: [], predictors: [], time_window: "", ...overrides });
const aims = (question: string, parts: Array<[string, FramingAim, Partial<FrameExtraction>]>): StudyFrame[] => {
  const frames: StudyFrame[] = [];
  for (const [sub, aim, overrides] of parts) frames.push(...buildFrames({ question, sub_question: sub, first_id: frames.length + 1, aim, extraction: extraction(overrides) }));
  // The normalizer labels the drug as a medication, as it does for a drug in the catalog.
  for (const frame of frames) if (frame.exposure) frame.exposure.normalized = { label_en: "Drug", category: "medication", source: "catalog" };
  return frames;
};
const config = { ...resolveBackendRuntimeConfig().question_scope, allowed_study_types: resolveBackendRuntimeConfig().question_scope.allowed_study_types.filter((type) => type !== "effect_modification") };
// The rewriting is tested on a scope that refuses effect modification, as pilot 1 did; from pilot 2 effect modification is allowed by
// default and only dose-response and mediation are rewritten (runtime-config).
const serviceFor = (question: string, frames: StudyFrame[], options: { limit?: number; assess_frame?: FrameAssessor } = {}) => new QuestionPipelineService({
  framing: { frame: async () => ({ frame_set: { schema_version: "1.0.0", original_question: question, frames: structuredClone(frames) }, audits: [] }) }, model: "test-model", data_source: { id: "simulated", version: "test" },
  catalog, archive_path: "/unused.zip", mapping: { assess: async (spec) => reviewFor(spec) }, runner: { run: async () => { throw new Error("A draft reads no patient data."); } }, executor: new RStudyMethodExecutor({ timeout_ms: 1_000 }), output_dir: "/unused",
  allowed_study_types: config.allowed_study_types, nearest_answerable: { max_aims_per_question: options.limit ?? config.nearest_answerable.max_aims_per_question },
  ...(options.assess_frame ? { assess_frame: options.assess_frame } : {}),
});

const QUESTION = "慢性肾病患者中，使用某药与不使用相比，死亡和住院时长的效果在男女之间有无差异？";
const fullyRefused = (): StudyFrame[] => aims(QUESTION, [[QUESTION, "effect_modification", { outcomes: ["死亡", "住院时长"], modifiers: ["性别"] }]]);

test("the default scope rewrites at most six aims per question", () => {
  assert.deepEqual(config.nearest_answerable, { max_aims_per_question: 6 });
});

test("a question whose every aim is refused now yields plans: overall effect and each sex, per outcome", async () => {
  const frames = fullyRefused();
  assert.deepEqual(frames.map(({ study_type }) => study_type), ["effect_modification", "effect_modification"]);
  const draft = await serviceFor(QUESTION, frames).draft(QUESTION);
  const byFrame = new Map(draft.frame_set.frames.map((frame) => [frame.frame_id, frame]));
  assert.deepEqual(draft.frame_set.frames.map(({ frame_id, study_type, subgroup, reformulation }) => [frame_id, study_type, subgroup?.label.en ?? "all", reformulation?.from_frame_id ?? null]), [
    ["f1", "effect_modification", "all", null], ["f2", "effect_modification", "all", null],
    ["f3", "treatment_effect", "all", "f1"], ["f4", "treatment_effect", "women", "f1"], ["f5", "treatment_effect", "men", "f1"],
    ["f6", "treatment_effect", "all", "f2"], ["f7", "treatment_effect", "women", "f2"], ["f8", "treatment_effect", "men", "f2"],
  ]);
  assert.deepEqual([...new Set(draft.plans.map(({ plan }) => plan.frame_id))], ["f3", "f4", "f5", "f6", "f7", "f8"]);
  assert.deepEqual(draft.plans.map(({ plan, status }) => [plan.plan_id, status]), ["f3", "f4", "f5", "f6", "f7", "f8"].map((id) => [id, "ready"]), JSON.stringify(draft.plans.map(({ blocked_outcome }) => blocked_outcome?.blockers)));
  assert.ok(draft.plans.some(({ status }) => status === "ready"), JSON.stringify(draft.plans.map(({ status, blocked_outcome }) => [status, blocked_outcome?.blockers])));
  // Every rewritten aim went through answerability and compilation like any aim: its StudySpec restricts the subgroup.
  const women = draft.plans.find(({ plan }) => plan.frame_id === "f4")!.plan.study_spec;
  assert.match(JSON.stringify(women.population?.criteria), /"condition_id":"population.subgroup".*"values":\["F"\]/u);
  assert.match(women.population!.description, /subgroup: women$/u);
  // The refused aims stay listed, with what they became instead of a dead end.
  assert.deepEqual(draft.unanswered_frames.map(({ frame }) => frame.frame_id), ["f1", "f2"]);
  assert.deepEqual(draft.unanswered_frames[0]!.reasons, [{
    en: "This version does not support this kind of analysis (whether a subgroup or sex changes the effect); it was rewritten automatically into the nearest analyses this version supports: overall effect, not split by sex; estimated among women only; estimated among men only.",
    zh: "本版本暂不支持此类分析（亚组或性别是否改变疗效）；已自动改写为本版本能做的最接近的分析：整体效应，不按“性别”分组；仅在女性中估计；仅在男性中估计。",
  }]);
  assert.deepEqual(byFrame.get("f1")!.reformulated_into, { rewrites: [
    { frame_id: "f3", label: byFrame.get("f3")!.reformulation!.label, existing: false },
    { frame_id: "f4", label: byFrame.get("f4")!.reformulation!.label, existing: false },
    { frame_id: "f5", label: byFrame.get("f5")!.reformulation!.label, existing: false },
  ], left_out: 0 });
  // The user still confirms the plan; it can now be locked.
  assert.doesNotThrow(() => lockQuestionPlan(draft, {}, "user"));
});

test("a mixed question that already asks the main effect does not get it twice; the subgroups are added", async () => {
  const main = "慢性肾病患者使用某药与不用某药的死亡差异";
  const question = `${main}，以及这种差异在男女之间是否不同`;
  const frames = aims(question, [[main, "main", {}], ["这种差异在男女之间是否不同", "effect_modification", { modifiers: ["性别"] }]]);
  assert.deepEqual(frames.map(({ study_type }) => study_type), ["treatment_effect", "effect_modification"]);
  const draft = await serviceFor(question, frames).draft(question);
  assert.deepEqual([...new Set(draft.plans.map(({ plan }) => plan.frame_id))], ["f1", "f3", "f4"], "one overall analysis (the question's own), then women and men");
  const refused = draft.frame_set.frames.find(({ frame_id }) => frame_id === "f2")!;
  assert.deepEqual(refused.reformulated_into!.rewrites.map(({ frame_id, existing }) => [frame_id, existing]), [["f1", true], ["f3", false], ["f4", false]]);
  assert.match(draft.unanswered_frames[0]!.reasons[0]!.zh, /整体效应，不按“性别”分组（问题中已有此分析）；仅在女性中估计；仅在男性中估计。$/u);
  assert.equal(draft.frame_set.frames.find(({ frame_id }) => frame_id === "f1")!.reformulation, undefined, "the question's own aim is not marked as a rewrite");
});

test("the limit keeps the overall effects before subgroups and says how many were left out", async () => {
  const draft = await serviceFor(QUESTION, fullyRefused(), { limit: 2 }).draft(QUESTION);
  assert.deepEqual(draft.frame_set.frames.filter(({ reformulation }) => reformulation).map(({ frame_id, subgroup, reformulation }) => [frame_id, subgroup ? "subgroup" : "overall", reformulation!.from_frame_id]), [["f3", "overall", "f1"], ["f4", "overall", "f2"]]);
  assert.deepEqual(draft.frame_set.frames.slice(0, 2).map(({ reformulated_into }) => reformulated_into!.left_out), [2, 2]);
  assert.match(draft.unanswered_frames[0]!.reasons[0]!.zh, /为控制分析数量，另有 2 项改写未加入。$/u);
  assert.match(draft.unanswered_frames[0]!.reasons[0]!.en, / 2 more rewritten analyses were left out to keep the number of analyses small\.$/u);
});

test("every refused aim keeps its overall effect beyond the limit, so no named outcome is dropped; only subgroups are cut", async () => {
  // Eight outcomes, each asked by sex: the limit of six used to drop the overall effect of the last two outcomes entirely.
  const outcomes = ["死亡", "住院时长", "再入院", "透析", "卒中", "心衰", "心梗", "感染"];
  const question = `慢性肾病患者中，使用某药与不使用相比，${outcomes.join("、")}的效果在男女之间有无差异？`;
  const frames = aims(question, [[question, "effect_modification", { outcomes, modifiers: ["性别"] }]]);
  assert.equal(frames.length, 8);
  const draft = await serviceFor(question, frames).draft(question);
  const rewritten = draft.frame_set.frames.filter(({ reformulation }) => reformulation);
  assert.deepEqual(rewritten.map(({ subgroup, reformulation }) => [reformulation!.from_frame_id, subgroup ? "subgroup" : "overall"]), frames.map(({ frame_id }) => [frame_id, "overall"]));
  assert.deepEqual(draft.frame_set.frames.slice(0, 8).map(({ reformulated_into }) => reformulated_into!.rewrites.length), [1, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(draft.frame_set.frames.slice(0, 8).map(({ reformulated_into }) => reformulated_into!.left_out), [2, 2, 2, 2, 2, 2, 2, 2]);
  for (const aim of draft.unanswered_frames) assert.doesNotMatch(aim.reasons[0]!.en, /rest of the question is analysed as usual/u);
  assert.equal(draft.plans.length >= 8, true, "each outcome has a plan");
});

test("planning again from the saved aims (re-analysis, --from-run) adds nothing twice", async () => {
  const first = await serviceFor(QUESTION, fullyRefused()).draft(QUESTION);
  const again = await serviceFor(QUESTION, first.frame_set.frames).draft(QUESTION);
  assert.deepEqual(again.frame_set.frames.map(({ frame_id }) => frame_id), first.frame_set.frames.map(({ frame_id }) => frame_id));
  assert.deepEqual(again.plans.map(({ plan }) => plan.plan_id), first.plans.map(({ plan }) => plan.plan_id));
  assert.deepEqual(again.unanswered_frames.map(({ reasons }) => reasons), first.unanswered_frames.map(({ reasons }) => reasons));
  assert.deepEqual(again.frame_set.frames.map(({ reformulated_into }) => reformulated_into), first.frame_set.frames.map(({ reformulated_into }) => reformulated_into));
});

test("with the limit at 0 nothing is rewritten and the scope gate answers as before", async () => {
  const draft = await serviceFor(QUESTION, fullyRefused(), { limit: 0 }).draft(QUESTION);
  assert.equal(draft.plans.length, 0);
  assert.equal(draft.frame_set.frames.length, 2);
  assert.equal(draft.unanswered_frames[0]!.reasons[0]!.zh, "本版本暂不支持此类分析（亚组或性别是否改变疗效）。请从本版本支持的问题类型中选一类，按格式改写后重新提交。");
});

test("a dose question and a mediation question about the same drug and outcome become one use-vs-no-use analysis", async () => {
  const question = "慢性肾病患者某药的剂量与死亡的关系，以及某药对死亡的影响有多少通过血压实现";
  const frames = aims(question, [
    ["慢性肾病患者某药的剂量与死亡的关系", "main", { goal: "relate_factor", comparator: "", dose_question: true }],
    ["某药对死亡的影响有多少通过血压实现", "mediation", { mediators: ["血压"] }],
  ]);
  assert.deepEqual(frames.map(({ study_type }) => study_type), ["dose_response", "mediation"]);
  const draft = await serviceFor(question, frames).draft(question);
  const rewritten = draft.frame_set.frames.filter(({ reformulation }) => reformulation);
  assert.deepEqual(rewritten.map(({ frame_id, study_type, reformulation }) => [frame_id, study_type, reformulation!.rules]), [["f3", "treatment_effect", ["dose_response.use_vs_no_use"]]]);
  assert.deepEqual(draft.frame_set.frames[1]!.reformulated_into!.rewrites.map(({ frame_id, existing }) => [frame_id, existing]), [["f3", true]]);
  assert.ok(draft.plans.length > 0 && draft.plans.every(({ plan }) => plan.frame_id === "f3"));
  assert.match(draft.unanswered_frames[0]!.reasons[0]!.zh, /已自动改写为本版本能做的最接近的分析：用与不用“某药”的比较。$/u);
});

test("a rewrite that cannot be answered either is listed with its own reason, and the refused aim says the rewrite was tried", async () => {
  const assess_frame: FrameAssessor = (frame) => frame.outcome?.text === "住院时长" ? { not_answerable: { slot: "outcome", text: "住院时长", reason: { en: "synthetic: not recorded.", zh: "合成：没有记录。" } } } : {};
  const draft = await serviceFor(QUESTION, fullyRefused(), { assess_frame }).draft(QUESTION);
  const failed = draft.unanswered_frames.filter(({ frame }) => frame.reformulation);
  assert.deepEqual(failed.map(({ frame }) => frame.frame_id), ["f6", "f7", "f8"]);
  assert.equal(failed[0]!.reasons[0]!.zh, "“住院时长”：合成：没有记录。");
  const refused = draft.unanswered_frames.find(({ frame }) => frame.frame_id === "f2")!;
  assert.equal(refused.reasons[0]!.zh, "本版本暂不支持此类分析（亚组或性别是否改变疗效）。已尝试自动改写为本版本能做的最接近的分析，但改写后的分析也无法进行，原因列在改写后的那部分。");
  assert.deepEqual([...new Set(draft.plans.map(({ plan }) => plan.frame_id))], ["f3", "f4", "f5"]);
});

test("addNearestAnswerable leaves aims in scope, and every aim when no scope or limit is set, as they are", () => {
  const frames = aims(QUESTION, [[QUESTION, "main", {}]]);
  assert.equal(addNearestAnswerable(frames, config.allowed_study_types, 6), frames);
  const refused = fullyRefused();
  assert.equal(addNearestAnswerable(refused, undefined, 6), refused);
  assert.equal(addNearestAnswerable(refused, config.allowed_study_types, 0), refused);
  assert.equal(addNearestAnswerable(refused, config.allowed_study_types, 6).length, 8);
});
