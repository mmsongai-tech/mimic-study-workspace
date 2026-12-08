import assert from "node:assert/strict";
import test from "node:test";
import type { PlanOutcome } from "../../question-pipeline/index.js";
import { buildFrames } from "../../study-framing/index.js";
import { buildLabeler } from "../chinese-rendering.js";
import { plainReading } from "../plain-reading.js";

// Made-up results; none comes from MIMIC. Each kind of answer gets wording a doctor can read to a patient: natural frequencies,
// an association, no statistics words.
const frameOf = (question: string, extraction: Record<string, unknown>) => buildFrames({ question, sub_question: question, first_id: 1, extraction: { goal: "evaluate_treatment", outcome_kind: "event", dose_question: false, population: "", exposure: "", exposure_categories: [], comparator: "", outcomes: [], composite_outcome: "", modifiers: [], mediators: [], predictors: [], time_window: "", ...extraction } as never })[0]!;
const plan = (overrides: Record<string, unknown>): PlanOutcome => ({ plan_id: "f1", frame_id: "f1", status: "completed", stage_reached: "analysis", blockers: [], ...overrides }) as unknown as PlanOutcome;
const result = (method: string, estimates: unknown[], extra: Record<string, unknown> = {}) => ({ method_id: method, method_library_version: "1", status: "completed", n_input: 500, n_analysed: 500, output_dir: "/x", warnings: [], figures: [], tables: {}, diagnostics: {}, estimates, ...extra });

test("a weighted drug comparison reads as two natural frequencies, an association, and whether chance could explain it", () => {
  const question = "冠心病患者使用阿托伐他汀与使用瑞舒伐他汀相比，院内死亡率是否不同";
  const frame = frameOf(question, { population: "冠心病患者", exposure: "阿托伐他汀", comparator: "瑞舒伐他汀", outcomes: ["院内死亡"] });
  const reading = plainReading(plan({ chosen_method: "treatment.iptw",
    study_spec: { exposure_or_predictors: [{ name: "Atorvastatin", role: "exposure", contrast: { kind: "binary_presence" } }], outcome: { name: "In-hospital death", role: "outcome", contrast: { kind: "binary_presence" } } },
    result: result("treatment.iptw", [{ term: "exposure", label: "Atorvastatin (IPTW)", measure: "odds_ratio", estimate: 1.3, ci_low: 1.01, ci_high: 1.68, p_value: 0.04 }], { diagnostics: { risk_exposed: 0.052, risk_unexposed: 0.04 } }) }), frame, buildLabeler([frame]))!;
  assert.match(reading.zh, /每 100 位中约 5 位发生院内死亡/u); assert.match(reading.zh, /每 100 位中约 4 位/u);
  assert.match(reading.zh, /瑞舒伐他汀/u, "the comparator is named");
  assert.match(reading.zh, /不太像只是偶然/u); assert.match(reading.zh, /不能证明/u);
  assert.match(reading.en, /Of every 100 people .*about 5 had in-hospital death; of every 100 .*about 4\./u);
  // The stated comparator is named in English too (round 7: a Chinese comparator was dropped and the sentence said "not receiving").
  assert.match(reading.en, /瑞舒伐他汀/u); assert.doesNotMatch(reading.en, /not receiving/u);
  assert.doesNotMatch(`${reading.zh} ${reading.en}`, /OR|odds ratio|P ?[<=]|95%|CI|IPTW/u, "no statistics words");
});

test("a cut-off group comparison of a measured outcome names both sides of the cut-off and gives averages and medians", () => {
  const question = "ICU患者入院血红蛋白<7 g/dL与≥7 g/dL相比，住院时间的差异";
  const frame = frameOf(question, { goal: "compare_groups", population: "ICU患者", exposure: "入院血红蛋白", outcomes: ["住院时间"], outcome_kind: "measurement" });
  const reading = plainReading(plan({ chosen_method: "tests.unadjusted",
    study_spec: { exposure_or_predictors: [{ name: "Admission Hemoglobin", role: "exposure", contrast: { kind: "threshold", operator: "lt", value: 7, unit: "g/dL" } }], outcome: { name: "Length of stay", role: "outcome" } },
    result: result("tests.unadjusted", [
      { term: "exposure", label: "Welch Two Sample t-test", measure: "mean_difference", estimate: 5.42, ci_low: 4.78, ci_high: 6.06, p_value: 0.0001 },
      { term: "group:0", label: "Admission Hemoglobin >= 7 g/dL (n=90)", measure: "mean", estimate: 9.1, ci_low: 9, ci_high: 9.2, p_value: null },
      { term: "group:1", label: "Admission Hemoglobin < 7 g/dL (n=40)", measure: "mean", estimate: 14.5, ci_low: 14, ci_high: 15, p_value: null },
    ], { tables: { group_outcomes: [{ group: "Admission Hemoglobin >= 7 g/dL", n: "90", mean: "9.10 (9.00-9.20)", median: "6.00 [3.50-10.20]" }, { group: "Admission Hemoglobin < 7 g/dL", n: "40", mean: "14.50 (14.00-15.00)", median: "10.10 [6.00-17.00]" }] } }) }), frame, buildLabeler([frame]))!;
  assert.match(reading.en, /Admission Hemoglobin < 7 g\/dL: about 14\.5 on average/u);
  assert.match(reading.en, /Median \(half the patients are below it\):.*10\.10/u);
  assert.match(reading.zh, /平均约 14\.5/u); assert.match(reading.zh, /中位数/u);
});

test("a prediction reads as a coin-toss comparison and a result that cannot be estimated is not passed on", () => {
  const question = "能否用年龄和乳酸预测住院死亡";
  const frame = frameOf(question, { goal: "predict", outcomes: ["住院死亡"], predictors: ["年龄", "乳酸"] });
  const prediction = plainReading(plan({ chosen_method: "prediction.logistic", study_spec: { outcome: { name: "In-hospital death", role: "outcome" } },
    result: result("prediction.logistic", [{ term: "auc", label: "Test-set AUC", measure: "auc", estimate: 0.78, ci_low: 0.75, ci_high: 0.81, p_value: null }]) }), frame, buildLabeler([frame]))!;
  assert.match(prediction.zh, /约有 78% 的机会/u); assert.match(prediction.en, /about 78% of the time \(50% is a coin toss\)/u);
  const unreliable = plainReading(plan({ chosen_method: "regression.adjusted", quality: { rules_version: "1", status: "fail", checks: [{ check_id: "group_sizes", status: "fail", title: { zh: "", en: "" }, observed: "", expected: "", message: { zh: "", en: "" } }] },
    study_spec: { outcome: { name: "Death", role: "outcome" } }, result: result("regression.adjusted", [{ term: "exposure", label: "x", measure: "odds_ratio", estimate: 9e9, ci_low: 0, ci_high: null, p_value: null }]) }), frame, buildLabeler([frame]));
  assert.ok(unreliable === undefined || /无法可靠估计|could not be estimated/u.test(unreliable.en + unreliable.zh));
});

test("the methods text states the data, the protocol elements and what the weighting actually did", async () => {
  const { methodsText } = await import("../methods-text.js");
  const protocol = { protocol_version: "1", design_checks: [], elements: [
    { key: "eligibility", label: { en: "Who is eligible", zh: "纳入人群" }, emulation: "Coronary heart disease; first hospital admission per patient", emulation_zh: "冠心病；每位患者首次住院" },
    { key: "treatment", label: { en: "", zh: "" }, emulation: "Atorvastatin within the first 24 hours", emulation_zh: "时间零点后 24 小时内有阿托伐他汀记录" },
    { key: "comparator", label: { en: "", zh: "" }, emulation: "Rosuvastatin", emulation_zh: "瑞舒伐他汀" },
    { key: "confounders", label: { en: "", zh: "" }, emulation: "Age, Sex", emulation_zh: "年龄、性别" },
  ] };
  const base = { chosen_method: "treatment.iptw", protocol, study_spec: { outcome_structure: "binary" }, result: result("treatment.iptw", [], { diagnostics: { weighting: "overlap" } }) };
  const en = methodsText(plan(base), "en", undefined)!; const zh = methodsText(plan(base), "zh", undefined)!;
  assert.match(en, /MIMIC-IV version 3\.1/u); assert.match(en, /Eligible patients: Coronary heart disease/u); assert.match(en, /comparison: Rosuvastatin/u);
  assert.match(en, /truncated at the 1st and 99th percentiles/u); assert.match(en, /overlap weights were used for the main estimate/u, "the weighting that ran is stated");
  assert.match(en, /complete-case/u); assert.match(zh, /重叠权重/u); assert.match(zh, /校正变量：年龄、性别/u);
  // A description is not described as adjusted.
  const description = methodsText(plan({ ...base, chosen_method: "descriptive.summary", result: result("descriptive.summary", []) }), "en", undefined)!;
  assert.doesNotMatch(description, /Adjusted for/u); assert.match(description, /Clopper-Pearson/u);
});
