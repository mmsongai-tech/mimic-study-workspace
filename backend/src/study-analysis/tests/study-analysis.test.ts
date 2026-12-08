import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assessMethodReadiness, methodOptions, RStudyMethodExecutor, type AnalysisDatasetProfile, type AnalysisOutcomeType } from "../index.js";
import type { StudyType } from "../../study-framing/index.js";

const STUDY_TYPES: StudyType[] = ["descriptive", "group_comparison", "association", "treatment_effect", "time_to_event", "longitudinal_change", "dose_response", "effect_modification", "mediation", "prediction"];
const OUTCOMES: AnalysisOutcomeType[] = ["binary", "continuous", "time_to_event"];

test("offers exactly three registered options for every study type and outcome type", async () => {
  const script = await readFile(new URL("../runtimes/r/study_methods.R", import.meta.url), "utf8");
  const implemented = new Set([...script.matchAll(/^\s+"([a-z_]+\.[a-z_]+)" = function/gmu)].map((match) => match[1]));
  for (const type of STUDY_TYPES) for (const outcome of OUTCOMES) {
    const options = methodOptions(type, outcome);
    assert.equal(options.length, 3, `${type}/${outcome}`);
    for (const option of options) {
      assert.ok(implemented.has(option.method_id), `${option.method_id} is not implemented in R`);
      assert.ok(option.label.zh && option.label.en && option.when_preferred.zh);
    }
  }
});

test("marks options unavailable with bilingual reasons when the data cannot support them", () => {
  const profile: AnalysisDatasetProfile = { rows: 80, outcome_type: "binary", events: 12, exposure_kind: "binary", exposure_group_sizes: [70, 10], covariates: 2, has_mediator: false, predictors: 0, has_time_to_event: false };
  const [iptw, psm, logistic] = methodOptions("treatment_effect", "binary").map((option) => assessMethodReadiness(option, profile));
  assert.equal(iptw!.available, false);
  assert.ok(iptw!.reasons.some(({ zh }) => /完整数据/u.test(zh)));
  assert.equal(psm!.available, false);
  assert.equal(logistic!.available, false);
  assert.ok(logistic!.reasons.some(({ en }) => /events/u.test(en)));
  const ready = assessMethodReadiness(methodOptions("association", "binary")[2]!, profile);
  assert.equal(ready.available, true);
});

// Deterministic simulated cohort with known effects; no real patient data.
const simulate = (n: number): Array<Record<string, unknown>> => {
  let seed = 42;
  const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const normal = (): number => Math.sqrt(-2 * Math.log(random() + 1e-12)) * Math.cos(2 * Math.PI * random());
  return Array.from({ length: n }, (_, index) => {
    const age = 65 + 12 * normal(); const male = random() < 0.5;
    const exposed = random() < 1 / (1 + Math.exp(-(-0.5 + 0.03 * (age - 65))));
    const mediator = 1 + 0.8 * Number(exposed) + normal();
    const died = random() < 1 / (1 + Math.exp(-(-1.5 - 0.6 * Number(exposed) + 0.04 * (age - 65) + 0.3 * mediator)));
    const hazard = 0.01 * Math.exp(-0.4 * Number(exposed) + 0.03 * (age - 65)); const eventTime = -Math.log(random() + 1e-12) / hazard; const censor = 30 + 300 * random();
    return { analysis_id: String(index), exposure: exposed, outcome: died, time: Math.min(eventTime, censor), event: eventTime <= censor ? 1 : 0, covariate_0: Math.round(age), covariate_1: male ? "M" : "F", mediator_0: mediator, predictor_0: Math.round(age), predictor_1: mediator };
  });
};

test("runs registered methods end to end in R and removes the patient-level input", { timeout: 300_000 }, async () => {
  const rows = simulate(800);
  // A private temporary root: the shared one also holds folders of analyses running in parallel (other tests, a local server).
  const base = await mkdtemp(join(tmpdir(), "study-analysis-test-"));
  const tempRoot = join(base, "tmp"); await mkdir(tempRoot);
  const executor = new RStudyMethodExecutor({ timeout_ms: 120_000, temp_root: tempRoot });
  const before = new Set((await readdir(tempRoot)).filter((name) => name.startsWith("mimic-study-method-")));
  try {
    const cases: Array<[string, "binary" | "time_to_event", string]> = [
      ["regression.adjusted", "binary", "odds_ratio"], ["treatment.iptw", "binary", "odds_ratio"], ["survival.cox", "time_to_event", "hazard_ratio"],
      ["modification.interaction", "binary", "odds_ratio"], ["mediation.product", "binary", "indirect_effect_product"], ["prediction.logistic", "binary", "odds_ratio"],
    ];
    for (const [method_id, outcome_type, measure] of cases) {
      const result = await executor.run(rows, { method_id, outcome_type, covariates: ["covariate_0", "covariate_1"], modifier: "covariate_1", mediator: "mediator_0", predictors: ["predictor_0", "predictor_1"], labels: { exposure: "Simulated drug" } }, join(base, method_id));
      assert.equal(result.status, "completed", `${method_id}: ${result.error ?? ""}`);
      assert.equal(result.n_analysed, 800);
      const estimate = result.estimates.find((row) => row.measure === measure);
      assert.ok(estimate && Number.isFinite(estimate.estimate) && Number(estimate.ci_low) <= Number(estimate.estimate) && Number(estimate.estimate) <= Number(estimate.ci_high), `${method_id} estimate`);
      assert.ok(Array.isArray(result.tables.table1) && result.tables.table1.length > 1, `${method_id} table 1`);
    }
    const cox = await executor.run(rows, { method_id: "survival.cox", outcome_type: "time_to_event", covariates: ["covariate_0"] }, join(base, "cox-check"));
    const hazard = cox.estimates.find(({ measure }) => measure === "hazard_ratio")!;
    assert.ok(Number(hazard.estimate) < 1, "the simulated protective effect is recovered");
    assert.ok(cox.figures.some(({ kind }) => kind === "kaplan_meier"));
    const after = (await readdir(tempRoot)).filter((name) => name.startsWith("mimic-study-method-") && !before.has(name));
    assert.deepEqual(after, [], "temporary patient-level CSV directories are removed");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("reports a failed method with its reason instead of throwing", { timeout: 120_000 }, async () => {
  const base = await mkdtemp(join(tmpdir(), "study-analysis-fail-"));
  try {
    const result = await new RStudyMethodExecutor().run(simulate(100), { method_id: "regression.rcs", outcome_type: "binary", covariates: [] }, base);
    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /continuous exposure/u);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("IPTW balances a rare exposure (weights are truncated within each treatment group)", { timeout: 120_000 }, async () => {
  let seed = 11; const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const rows = Array.from({ length: 6000 }, (_, index) => {
    const age = 40 + 50 * random();
    const exposed = random() < 1 / (1 + Math.exp(-(-6 + 0.06 * age)));
    return { analysis_id: String(index), exposure: exposed, outcome: random() < 0.05 + 0.002 * (age - 40), covariate_0: age };
  });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-rare-"));
  try {
    const result = await new RStudyMethodExecutor().run(rows, { method_id: "treatment.iptw", outcome_type: "binary", covariates: ["covariate_0"] }, base);
    assert.equal(result.status, "completed", result.error);
    const balance = result.tables.balance![0]!;
    assert.ok(Number(balance.smd_before) > 0.3, "the simulated exposure is imbalanced on age");
    assert.ok(Number(balance.smd_after) < 0.1, `weighting balances age (after ${balance.smd_after})`);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("when IPTW leaves the groups unbalanced, overlap weights balance them and IPTW stays as a sensitivity row", { timeout: 120_000 }, async () => {
  let seed = 7; const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const normal = (): number => Math.sqrt(-2 * Math.log(random() || 1e-9)) * Math.cos(2 * Math.PI * random());
  // Strong confounding: nearly every patient with a high score is exposed, so truncated inverse weights cannot balance the score.
  const make = (strength: number) => Array.from({ length: 4000 }, (_, index) => {
    const score = normal(); const flag = random() < 0.4;
    const exposed = random() < 1 / (1 + Math.exp(-(-0.5 + strength * score + (flag ? 0.8 : 0))));
    return { analysis_id: String(index), exposure: exposed, outcome: random() < 1 / (1 + Math.exp(-(-2 + 0.6 * score + 0.3 * Number(exposed)))), covariate_0: score, covariate_1: flag };
  });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-overlap-"));
  try {
    const config = { method_id: "treatment.iptw", outcome_type: "binary" as const, covariates: ["covariate_0", "covariate_1"] };
    const strong = await new RStudyMethodExecutor().run(make(3.5), config, join(base, "strong"));
    assert.equal(strong.status, "completed", strong.error);
    assert.equal(strong.diagnostics.weighting, "overlap");
    assert.ok(Number(strong.diagnostics.max_smd_after_iptw) > 0.1, `IPTW was unbalanced (${strong.diagnostics.max_smd_after_iptw})`);
    assert.ok(Number(strong.diagnostics.max_smd_after) <= 0.01, `overlap weights balance the means exactly (${strong.diagnostics.max_smd_after})`);
    assert.ok(strong.estimates.some(({ label }) => label.endsWith("(overlap weights)")) && strong.estimates.some(({ label }) => label.endsWith("(IPTW, sensitivity)")));
    assert.ok(strong.warnings.some((text) => text.startsWith("Inverse probability weights left the groups unbalanced")));
    assert.ok(!strong.warnings.some((text) => text.startsWith("Residual imbalance after adjustment")), "the balance warning belongs to the weights used");
    const mild = await new RStudyMethodExecutor().run(make(0.5), config, join(base, "mild"));
    assert.equal(mild.diagnostics.weighting, "iptw", "IPTW is kept when it balances the groups");
    assert.ok(mild.estimates.some(({ label }) => label.endsWith("(IPTW)")));
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("event minimums do not apply to continuous outcomes", () => {
  const profile: AnalysisDatasetProfile = { rows: 5000, outcome_type: "continuous", exposure_kind: "binary", exposure_group_sizes: [1500, 3500], covariates: 3, modifier_levels: [2400, 2600], has_mediator: false, predictors: 0, has_time_to_event: false };
  const [interaction] = methodOptions("effect_modification", "continuous").map((option) => assessMethodReadiness(option, profile));
  assert.equal(interaction!.available, true, JSON.stringify(interaction!.reasons));
});

test("the weighted interaction analysis weights the effect inside each level of the modifier, not only the interaction test", { timeout: 300_000 }, async () => {
  const rows = simulate(1200);
  const executor = new RStudyMethodExecutor({ timeout_ms: 120_000 });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-weighted-"));
  try {
    const config = { outcome_type: "binary" as const, covariates: ["covariate_0", "covariate_1"], modifier: "covariate_1", labels: { exposure: "Simulated drug", covariate_1: "Sex" } };
    const plain = await executor.run(rows, { ...config, method_id: "modification.interaction" }, join(base, "plain"));
    const weighted = await executor.run(rows, { ...config, method_id: "modification.iptw_interaction" }, join(base, "weighted"));
    assert.equal(plain.status, "completed", plain.error ?? ""); assert.equal(weighted.status, "completed", weighted.error ?? "");
    assert.ok(plain.estimates.every(({ label }) => !String(label).includes("IPTW")));
    const strata = weighted.estimates.filter(({ label }) => String(label).includes("Sex = "));
    assert.equal(strata.length, 2);
    assert.ok(strata.every(({ label }) => String(label).includes("(IPTW)")), "each level's effect is an IPTW estimate");
    assert.notEqual(strata[0]!.estimate, plain.estimates.find(({ label }) => String(label).includes(String(strata[0]!.label).split(" in ")[1]!.split(" (")[0]!))?.estimate, "weighting changes the estimate");
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("the weighted interaction test compares the level estimates it reports", { timeout: 120_000 }, async () => {
  // Like an alpha-blocker in hypertension: the drug is rare and strongly confounded in women, with the same true effect in both sexes.
  // On a real question, a likelihood-ratio test of a model weighted over the whole cohort gave a very small P value for level
  // estimates whose difference was smaller than its standard error.
  let seed = 11; const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const rows = Array.from({ length: 4000 }, (_, index) => {
    const female = random() < 0.45; const severity = random();
    const exposed = random() < (female ? 0.02 + 0.2 * severity ** 3 : 0.1 + 0.2 * severity);
    return { analysis_id: String(index), exposure: exposed, outcome: -2 * Number(exposed) + 6 * severity + 3 * (random() - 0.5) * 4, covariate_0: severity, covariate_1: female ? 1 : 0 };
  });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-interaction-"));
  try {
    const result = await new RStudyMethodExecutor().run(rows, { method_id: "modification.iptw_interaction", outcome_type: "continuous", covariates: ["covariate_0", "covariate_1"], modifier: "covariate_1", labels: { covariate_1: "Sex" } }, base);
    assert.equal(result.status, "completed", result.error);
    const levels = result.estimates.filter(({ label }) => String(label).includes("Sex = ") && String(label).includes("(IPTW)"));
    assert.equal(levels.length, 2);
    const se = levels.map(({ ci_low, ci_high }) => (Number(ci_high) - Number(ci_low)) / (2 * 1.959964));
    const z = (Number(levels[0]!.estimate) - Number(levels[1]!.estimate)) / Math.sqrt(se[0]! ** 2 + se[1]! ** 2);
    const normal = (x: number): number => 0.5 * (1 + Math.sign(x) * Math.sqrt(1 - Math.exp(-2 * x * x / Math.PI))); // within 0.002, enough here
    const expected = 2 * (1 - normal(Math.abs(z)));
    const reported = Number(result.diagnostics.p_interaction);
    assert.ok(Math.abs(reported - expected) < 0.01, `interaction P ${reported} is the Wald test of the reported level estimates (${expected})`);
    const effective = Number(result.diagnostics.effective_sample_size);
    assert.ok(effective > 0 && effective <= rows.length, `effective sample of the level weights (${effective})`);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("an E-value accompanies each ratio estimate and follows the published formula", { timeout: 120_000 }, async () => {
  let seed = 5; const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const rows = Array.from({ length: 5000 }, (_, index) => {
    const age = 40 + 50 * random(); const exposed = random() < 0.4;
    return { analysis_id: String(index), exposure: exposed, outcome: random() < (exposed ? 0.08 : 0.04), covariate_0: age };
  });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-evalue-"));
  try {
    const result = await new RStudyMethodExecutor().run(rows, { method_id: "treatment.iptw", outcome_type: "binary", covariates: ["covariate_0"] }, base);
    assert.equal(result.status, "completed", result.error);
    const main = result.estimates.find(({ label }) => !label.includes("sensitivity"))!;
    const entry = result.tables.sensitivity!.find((row) => row.estimate === main.label)!;
    const rr = Math.max(main.estimate!, 1 / main.estimate!);
    assert.equal(Number(entry.e_value), Number((rr + Math.sqrt(rr * (rr - 1))).toFixed(2)));
    assert.ok(Number(entry.e_value_ci) >= 1 && Number(entry.e_value_ci) <= Number(entry.e_value));
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("a prediction is compared with a model of the background characteristics alone and cross-validated", { timeout: 120_000 }, async () => {
  let seed = 9; const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const rows = Array.from({ length: 3000 }, (_, index) => {
    const age = 40 + 50 * random(); const lactate = 4 * random();
    const risk = 1 / (1 + Math.exp(-(-4 + 0.02 * (age - 60) + 1.1 * lactate)));
    return { analysis_id: String(index), outcome: random() < risk, predictor_0: lactate, covariate_0: age };
  });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-prediction-"));
  try {
    const result = await new RStudyMethodExecutor().run(rows, { method_id: "prediction.logistic", outcome_type: "binary", covariates: ["covariate_0"], predictors: ["predictor_0"] }, base);
    assert.equal(result.status, "completed", result.error);
    const auc = (term: string) => result.estimates.find((estimate) => estimate.term === term)!.estimate!;
    const model = result.estimates.find(({ term }) => term === "auc")!.estimate!;
    assert.ok(auc("auc_baseline") < model, "lactate adds discrimination over age alone");
    assert.ok(auc("auc_cv") > 0.6 && auc("auc_cv") < 1);
    assert.ok(Number(result.diagnostics.auc_gain_over_baseline) > 0 && Number(result.diagnostics.auc_gain_p) < 0.05);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("a prediction fitted on complete cases is compared with one that imputes missing predictors", { timeout: 180_000 }, async () => {
  let seed = 21; const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const rows = Array.from({ length: 2500 }, (_, index) => {
    const age = 40 + 50 * random(); const lactate = 4 * random();
    const risk = 1 / (1 + Math.exp(-(-4 + 0.02 * (age - 60) + 1.1 * lactate)));
    return { analysis_id: String(index), outcome: random() < risk, predictor_0: random() < 0.4 ? null : lactate, covariate_0: age };
  });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-imputed-"));
  try {
    const result = await new RStudyMethodExecutor().run(rows, { method_id: "prediction.logistic", outcome_type: "binary", covariates: ["covariate_0"], predictors: ["predictor_0"] }, base);
    assert.equal(result.status, "completed", result.error);
    const imputed = result.estimates.find(({ term }) => term === "auc_imputed");
    assert.ok(imputed, `the imputed comparison is reported (${result.warnings.join("; ")})`);
    assert.ok(imputed!.estimate! > 0.5 && imputed!.estimate! < 1);
    assert.ok(Number(result.diagnostics.imputed_incomplete_rows) > 800);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("a group with no events gets a finite Firth estimate beside the diverging usual one", { timeout: 120_000 }, async () => {
  let seed = 3; const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const rows = Array.from({ length: 3000 }, (_, index) => {
    const age = 40 + 50 * random(); const exposed = index < 40;
    return { analysis_id: String(index), exposure: exposed, outcome: !exposed && random() < 0.1, covariate_0: age };
  });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-firth-"));
  try {
    const result = await new RStudyMethodExecutor().run(rows, { method_id: "regression.adjusted", outcome_type: "binary", covariates: ["covariate_0"] }, base);
    assert.equal(result.status, "completed", result.error);
    const firth = result.estimates.find(({ term }) => term === "exposure_firth");
    assert.ok(firth, "a Firth estimate is added when a group has no events");
    assert.ok(firth!.estimate! > 0 && firth!.estimate! < 1, "no events among the exposed means a protective but finite odds ratio");
    assert.ok(Number.isFinite(firth!.ci_low!) && Number.isFinite(firth!.ci_high!) && firth!.ci_high! < 100);
    assert.ok(result.warnings.some((warning) => /because the exposed group has fewer than 10 outcome events and the usual odds ratio diverged/u.test(warning)), "the warning names both triggers");
  } finally { await rm(base, { recursive: true, force: true }); }
});

// Review of 2026-11-11 (paper brief C4): the Firth check also fired when the analysis produced no odds ratio at all, so a modified
// Poisson model and an unadjusted test with plenty of events got an "adjusted Firth OR" and the false warning "a group has few
// events or the usual estimate diverged"; for the unadjusted test that Firth OR then held the only E-value.
const lcg = (start: number) => { let seed = start; return (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; };
const firthWarnings = (warnings: string[]) => warnings.filter((warning) => /Firth/u.test(warning));
/** Every E-value row names the estimate it describes by term, label and measure, and that estimate exists. */
const assertEValuesTied = (result: Awaited<ReturnType<RStudyMethodExecutor["run"]>>, method: string) => {
  for (const row of result.tables.sensitivity ?? []) {
    assert.ok(typeof row.term === "string" && typeof row.measure === "string", `${method}: the E-value row names its term and measure`);
    assert.ok(result.estimates.some(({ term, label, measure }) => term === row.term && label === row.estimate && measure === row.measure), `${method}: the E-value row ${String(row.estimate)} belongs to a reported estimate`);
  }
};

test("an analysis that does not answer with a logistic odds ratio never gets a Firth estimate or its warning", { timeout: 300_000 }, async () => {
  const random = lcg(31);
  // Plenty of events in both groups (about 15% and 10% of 3,000 simulated patients).
  const rows = Array.from({ length: 3000 }, (_, index) => {
    const age = 40 + 50 * random(); const exposed = random() < 0.4;
    return { analysis_id: String(index), exposure: exposed, outcome: random() < (exposed ? 0.15 : 0.1), covariate_0: age, mediator_0: age + 5 * random() };
  });
  // Few events among the exposed: the risk ratio is unstable, but it still has no Firth counterpart.
  const sparse = rows.map((row, index) => ({ ...row, exposure: index < 200, outcome: index < 200 ? index % 40 === 0 : row.outcome }));
  const executor = new RStudyMethodExecutor({ timeout_ms: 120_000 });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-no-firth-"));
  try {
    const config = { outcome_type: "binary" as const, covariates: ["covariate_0"], mediator: "mediator_0", labels: { exposure: "Simulated drug" } };
    for (const method_id of ["regression.modified_poisson", "tests.unadjusted", "mediation.product", "regression.adjusted", "treatment.iptw"]) {
      const result = await executor.run(rows, { ...config, method_id }, join(base, method_id));
      assert.equal(result.status, "completed", `${method_id}: ${result.error ?? ""}`);
      assert.equal(result.estimates.some(({ term }) => term === "exposure_firth"), false, `${method_id}: no Firth estimate with plenty of events`);
      assert.deepEqual(firthWarnings(result.warnings), [], `${method_id}: no Firth warning`);
      assertEValuesTied(result, method_id);
    }
    const unadjusted = await executor.run(rows, { ...config, method_id: "tests.unadjusted" }, join(base, "unadjusted-again"));
    assert.equal(unadjusted.tables.sensitivity, undefined, "a risk difference and a test have no E-value, and no other estimate supplies one");
    const poisson = await executor.run(sparse, { ...config, method_id: "regression.modified_poisson" }, join(base, "sparse-poisson"));
    assert.equal(poisson.status, "completed", poisson.error ?? "");
    assert.equal(poisson.estimates.some(({ term }) => term === "exposure_firth"), false, "a risk ratio with few events still gets no Firth odds ratio");
    assert.deepEqual(firthWarnings(poisson.warnings), []);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("a logistic analysis gets a Firth estimate when a group has few events, and the warning names that trigger", { timeout: 120_000 }, async () => {
  const random = lcg(37);
  // 200 exposed with 5 events (a finite but unstable odds ratio), 2,800 unexposed with about 10% events.
  const rows = Array.from({ length: 3000 }, (_, index) => {
    const exposed = index < 200;
    return { analysis_id: String(index), exposure: exposed, outcome: exposed ? index % 40 === 0 : random() < 0.1, covariate_0: 40 + 50 * random() };
  });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-few-events-"));
  try {
    const result = await new RStudyMethodExecutor().run(rows, { method_id: "regression.adjusted", outcome_type: "binary", covariates: ["covariate_0"], labels: { exposure: "Simulated drug" } }, base);
    assert.equal(result.status, "completed", result.error);
    const firth = result.estimates.find(({ term }) => term === "exposure_firth");
    assert.ok(firth && Number.isFinite(firth.estimate) && firth.estimate! > 0, "a Firth odds ratio is added");
    assert.equal(firth!.measure, "odds_ratio");
    assert.match(firth!.label, /<10 events exposed/u, "a small event count is shown as <10, not exactly");
    const [warning, ...others] = firthWarnings(result.warnings);
    assert.equal(others.length, 0);
    assert.match(warning ?? "", /because the exposed group has fewer than 10 outcome events;/u);
    assert.doesNotMatch(warning ?? "", /diverged|unexposed group/u, "the usual odds ratio is finite here, so divergence is not claimed");
    assertEValuesTied(result, "regression.adjusted");
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("a logistic analysis whose odds ratio diverges from separation gets a Firth estimate, and the warning names the diverged estimates", { timeout: 120_000 }, async () => {
  const random = lcg(41);
  // Every one of 80 exposed patients has the outcome (separation) although both groups have plenty of events.
  const rows = Array.from({ length: 3000 }, (_, index) => {
    const exposed = index < 80;
    return { analysis_id: String(index), exposure: exposed, outcome: exposed || random() < 0.1, covariate_0: 40 + 50 * random() };
  });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-separation-"));
  try {
    const result = await new RStudyMethodExecutor().run(rows, { method_id: "regression.adjusted", outcome_type: "binary", covariates: ["covariate_0"], labels: { exposure: "Simulated drug" } }, base);
    assert.equal(result.status, "completed", result.error);
    const firth = result.estimates.find(({ term }) => term === "exposure_firth");
    assert.ok(firth && Number.isFinite(firth.estimate) && firth.estimate! > 1 && Number.isFinite(firth.ci_high), "the Firth odds ratio stays finite");
    const [warning] = firthWarnings(result.warnings);
    assert.match(warning ?? "", /for Simulated drug \(adjusted\) because the usual odds ratio diverged;/u);
    assert.doesNotMatch(warning ?? "", /fewer than/u, "both groups have plenty of events, so few events are not claimed");
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("a continuous exposure is also reported per one standard deviation", { timeout: 120_000 }, async () => {
  let seed = 17; const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const rows = Array.from({ length: 2000 }, (_, index) => {
    const lipid = 100 + 40 * random(); const age = 40 + 50 * random();
    return { analysis_id: String(index), exposure: lipid, outcome: random() < 1 / (1 + Math.exp(-(-3 + 0.02 * (lipid - 120)))), covariate_0: age };
  });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-sd-"));
  try {
    const result = await new RStudyMethodExecutor().run(rows, { method_id: "regression.adjusted", outcome_type: "binary", covariates: ["covariate_0"] }, base);
    assert.equal(result.status, "completed", result.error);
    const perUnit = result.estimates.find(({ label }) => label.endsWith("(adjusted)"))!.estimate!;
    const perSd = result.estimates.find(({ term }) => term === "exposure_per_sd")!;
    const spread = Math.sqrt(rows.reduce((sum, row) => sum + (row.exposure - rows.reduce((a, r) => a + r.exposure, 0) / rows.length) ** 2, 0) / (rows.length - 1));
    assert.ok(Math.abs(perSd.estimate! - Math.exp(Math.log(perUnit) * spread)) < 1e-3);
    assert.match(perSd.label, /per 1 SD/u);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("a yes/no outcome that happens to nobody leaves no method available, with the reason", () => {
  const profile: AnalysisDatasetProfile = { rows: 4000, outcome_type: "binary", events: 0, exposure_kind: "continuous", covariates: 3, has_mediator: false, predictors: 0, has_time_to_event: false };
  const options = methodOptions("association", "binary").map((option) => assessMethodReadiness(option, profile));
  assert.ok(options.length > 0 && options.every(({ available }) => !available));
  assert.ok(options.every(({ reasons }) => reasons.some(({ en }) => /does not vary/u.test(en))));
});

test("a dose that takes only a few distinct values falls back to the linear term instead of failing on the spline knots", { timeout: 120_000 }, async () => {
  const base = await mkdtemp(join(tmpdir(), "study-analysis-fewdose-"));
  try {
    let seed = 5; const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    const rows = Array.from({ length: 600 }, (_, index) => { const dose = random() < 0.8 ? 0 : random() < 0.7 ? 1 : 2; return { analysis_id: String(index), exposure: dose, outcome: random() < 0.2 + 0.05 * dose, covariate_0: 40 + 40 * random() }; });
    const result = await new RStudyMethodExecutor().run(rows, { method_id: "regression.rcs", outcome_type: "binary", covariates: ["covariate_0"] }, base);
    assert.equal(result.status, "completed", result.error ?? "");
    assert.ok(result.estimates.some(({ measure }) => measure === "odds_ratio"));
    assert.ok(result.warnings.some((warning) => /too few distinct values for a spline/u.test(warning)));
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("describes each characteristic overall and by a yes/no grouping without dropping rows, and tests between groups only when asked", { timeout: 300_000 }, async () => {
  // Simulated rows: the grouping is a drug received or not, one characteristic is missing for a quarter of the rows, one is yes/no.
  const rows = simulate(400).map((row, index) => ({ analysis_id: row.analysis_id, exposure: row.exposure, characteristic_0: row.covariate_0, ...(index % 4 ? { characteristic_1: row.mediator_0 } : {}), characteristic_2: row.outcome, covariate_0: row.covariate_1 }));
  const executor = new RStudyMethodExecutor({ timeout_ms: 120_000 });
  const base = await mkdtemp(join(tmpdir(), "study-description-test-"));
  try {
    const config = (method_id: string) => ({ method_id, outcome_type: "binary" as const, covariates: ["covariate_0"], characteristics: ["characteristic_0", "characteristic_1", "characteristic_2"], labels: { exposure: "Simulated drug", characteristic_0: "Age", characteristic_1: "Marker", characteristic_2: "Death", covariate_0: "Sex" } });
    const summary = await executor.run(rows, config("descriptive.summary"), join(base, "summary"));
    assert.equal(summary.status, "completed", summary.error);
    assert.equal(summary.n_analysed, 400, "a description drops no row for a missing value");
    const labels = summary.estimates.map(({ label }) => label);
    for (const expected of ["Simulated drug: yes (overall)", "Age (overall)", "Age in Simulated drug = yes", "Marker in Simulated drug = no", "Death (overall)"]) assert.ok(labels.includes(expected), expected);
    const death = summary.estimates.find(({ label }) => label === "Death (overall)")!;
    assert.equal(death.measure, "proportion");
    assert.ok(Number(death.ci_low) < Number(death.estimate) && Number(death.estimate) < Number(death.ci_high));
    assert.ok(!summary.estimates.some(({ measure }) => measure === "test_statistic" || measure === "odds_ratio"), "no test and no effect estimate unless asked");
    const table1 = summary.tables.table1!;
    assert.deepEqual(Object.keys(table1[0]!), ["variable", "overall", "exposed", "unexposed", "missing"]);
    assert.equal(table1.find(({ variable }) => variable === "Marker")?.missing, "100");
    const stratified = await executor.run(rows, config("descriptive.stratified"), join(base, "stratified"));
    assert.equal(stratified.estimates.filter(({ measure }) => measure === "test_statistic").length, 3);
    const rates = await executor.run(rows, config("descriptive.rates"), join(base, "rates"));
    assert.ok(!rates.estimates.some(({ label }) => label === "Age (overall)") && rates.estimates.some(({ label }) => label === "Age in Simulated drug = yes"));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

// Synthetic data: changing the other stratum cannot change the Firth refit for the reported first stratum.
test("the Firth estimate refits the headline subgroup and its own weights", { timeout: 120_000 }, async () => {
  const random = lcg(179);
  const rows = Array.from({ length: 1200 }, (_, index) => {
    const modifier = index < 600 ? 0 : 1;
    const covariate = random();
    const exposure = random() < (0.15 + 0.6 * covariate);
    const outcome = modifier === 0 && exposure ? false : random() < (modifier === 0 ? 0.12 : 0.25);
    return { analysis_id: String(index), exposure, outcome, covariate_0: covariate, modifier_0: modifier };
  });
  const changedOtherGroup = rows.map((row) => row.modifier_0 === 1 ? { ...row, outcome: !row.outcome } : row);
  const executor = new RStudyMethodExecutor({ timeout_ms: 120_000 });
  const base = await mkdtemp(join(tmpdir(), "study-analysis-firth-subgroup-"));
  try {
    for (const method_id of ["modification.stratified", "modification.iptw_interaction"]) {
      const config = { method_id, outcome_type: "binary" as const, covariates: ["covariate_0"], modifier: "modifier_0" };
      const first = await executor.run(rows, config, join(base, method_id, "first"));
      const second = await executor.run(changedOtherGroup, config, join(base, method_id, "second"));
      assert.equal(first.status, "completed", first.error);
      assert.equal(second.status, "completed", second.error);
      const a = first.estimates.find(({ term }) => term === "exposure_firth");
      const b = second.estimates.find(({ term }) => term === "exposure_firth");
      assert.ok(a && b, `${method_id}: sparse headline has a Firth refit`);
      assert.match(a.label, /modifier_0 = 0/u);
      assert.equal(a.estimate, b.estimate, `${method_id}: refit must use the headline subgroup`);
      assert.equal(a.ci_low, b.ci_low);
      assert.equal(a.ci_high, b.ci_high);
    }
  } finally { await rm(base, { recursive: true, force: true }); }
});
