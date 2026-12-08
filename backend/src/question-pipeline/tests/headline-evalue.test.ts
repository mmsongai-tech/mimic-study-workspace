import assert from "node:assert/strict";
import test from "node:test";
import { headlineEValue } from "../index.js";
import type { PlanOutcome } from "../index.js";

// Synthetic numbers (not from MIMIC). Review of 2026-11-11 (paper brief C4): the report quoted the first E-value row, which could
// belong to a Firth or other secondary estimate, and quoted it for a result that was not reliably estimable.
type Result = NonNullable<PlanOutcome["result"]>;
const estimate = (term: string, label: string, measure: string, value: number) => ({ term, label, measure, estimate: value, ci_low: value * 0.8, ci_high: value * 1.25, p_value: 0.01 });
const row = (of: { term: string; label: string; measure: string }, e_value: number, e_value_ci: number | null = 1.2) => ({ estimate: of.label, term: of.term, measure: of.measure, e_value, e_value_ci });
const plan = (method: string, estimates: Result["estimates"], sensitivity: Array<Record<string, unknown>>, extra: Partial<Pick<PlanOutcome, "status" | "quality">> & { diagnostics?: Record<string, unknown> } = {}) => ({
  status: extra.status ?? "completed" as const, chosen_method: method, ...(extra.quality ? { quality: extra.quality } : {}),
  result: { method_id: method, method_library_version: "test", status: "completed" as const, n_input: 1000, n_analysed: 1000, estimates, diagnostics: extra.diagnostics ?? {}, warnings: [], tables: { sensitivity }, figures: [], output_dir: "/x" },
});

const adjusted = estimate("exposure", "Drug (adjusted)", "odds_ratio", 1.8);
const crude = estimate("exposure", "Drug (crude)", "odds_ratio", 2.2);
const firth = estimate("exposure_firth", "Drug (Firth penalised likelihood, sparse data; <10 events exposed / 120 unexposed)", "odds_ratio", 0.3);

test("the headline E-value is the headline estimate's own row, whatever the order of the rows", () => {
  const evalue = headlineEValue(plan("regression.adjusted", [adjusted, crude, firth], [row(firth, 5.63), row(crude, 3.1), row(adjusted, 2.0, 1.4)]));
  assert.deepEqual(evalue, { label: "Drug (adjusted)", e_value: 2.0, e_value_ci: 1.4 });
});

test("no headline E-value when the headline has none, even if a Firth or secondary estimate has one", () => {
  const difference = estimate("exposure", "Drug (risk difference)", "risk_difference", 0.05);
  const test_ = { ...estimate("exposure", "Chi-squared test", "test_statistic", 9), ci_low: null, ci_high: null };
  assert.equal(headlineEValue(plan("tests.unadjusted", [test_, difference, firth], [row(firth, 5.63)])), undefined);
  // A row that names another estimate's term or measure under the same label does not describe the headline.
  assert.equal(headlineEValue(plan("regression.adjusted", [adjusted], [{ ...row(adjusted, 2.0), term: "exposure_firth" }])), undefined);
  assert.equal(headlineEValue(plan("regression.adjusted", [adjusted], [{ ...row(adjusted, 2.0), measure: "risk_ratio" }])), undefined);
  // An E-value that is not a finite number is not quoted.
  assert.equal(headlineEValue(plan("regression.adjusted", [adjusted], [{ ...row(adjusted, 2.0), e_value: null }])), undefined);
});

test("no headline E-value for a result that is not reliably estimable, did not complete, is a prediction or is a description", () => {
  const failed = { rules_version: "1.1.0", status: "fail" as const, checks: [{ check_id: "outcome_events", status: "fail" as const, title: { en: "Outcome events", zh: "结局事件数" }, observed: "<10 of 600", expected: "≥ 20 events", message: { en: "Too few.", zh: "过少。" } }] };
  assert.equal(headlineEValue(plan("regression.adjusted", [adjusted], [row(adjusted, 2.0)], { quality: failed })), undefined);
  assert.equal(headlineEValue(plan("regression.adjusted", [adjusted], [row(adjusted, 2.0)], { status: "failed" })), undefined);
  const auc = estimate("auc", "Test-set AUC", "auc", 0.7);
  const predictor = estimate("predictor_0", "Lactate (per unit)", "odds_ratio", 1.5);
  assert.equal(headlineEValue(plan("prediction.logistic", [predictor, auc], [row(predictor, 2.4)])), undefined);
  const share = estimate("group:yes", "Drug: yes (overall)", "proportion", 0.4);
  assert.equal(headlineEValue(plan("descriptive.summary", [share], [])), undefined);
});

test("an effect-modification analysis quotes the E-value of the subgroup estimate it shows, named by its label; rows without a term are matched by label", () => {
  const female = estimate("exposure", "Drug in Sex = F", "odds_ratio", 0.8);
  const male = estimate("exposure", "Drug in Sex = M", "odds_ratio", 0.6);
  const legacy = [{ estimate: male.label, e_value: 2.7, e_value_ci: 1.5 }, { estimate: female.label, e_value: 1.8, e_value_ci: 1 }];
  assert.deepEqual(headlineEValue(plan("modification.interaction", [female, male], legacy, { diagnostics: { p_interaction: 0.4 } })), { label: "Drug in Sex = F", e_value: 1.8, e_value_ci: 1 });
});

test("a diverged headline without a finite interval never quotes its saved E-value", () => {
  for (const ci_high of [null, Number.POSITIVE_INFINITY]) {
    const diverged = { ...adjusted, ci_high };
    assert.equal(headlineEValue(plan("regression.adjusted", [diverged], [row(adjusted, 2.0)])), undefined);
  }
});
