import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findInTable, findInText } from "../../small-counts/tests/exposed-small-counts.js";
import { PATIENT_COUNT_DIAGNOSTICS, RStudyMethodExecutor, type StudyMethodConfig, type StudyMethodResult } from "../index.js";

/**
 * Review of 2026-11-11 (paper brief, "Disclosure"): R wrote exact small counts into estimate labels ("yes (n=5)", the Firth label's
 * event counts) and per-group propensity-score minimum and maximum (single patients' values) into result.json. Synthetic cohorts
 * with small groups are run through the methods that write counts, and everything R hands to a reader is scanned.
 */

const SCRIPT = new URL("../runtimes/r/study_methods.R", import.meta.url);
/** Every diagnostic the library writes that is a statistic, not a count of patients. A new diagnostic must join one of the two lists. */
const STATISTIC_DIAGNOSTICS = ["events_per_parameter", "risk_exposed", "risk_unexposed", "ps_spread_exposed", "ps_spread_unexposed", "max_smd_after", "max_smd_after_iptw", "weighting", "caliper_logit", "ph_test_global_p", "logrank_p",
  "p_overall", "p_nonlinear", "p_trend", "p_interaction", "brier", "calibration_intercept", "calibration_slope", "imputed_auc_gain_over_baseline", "auc_gain_over_baseline", "auc_gain_p"];

test("every diagnostic of the R library is declared a patient count or a statistic, and no label prints a raw count", async () => {
  const script = await readFile(SCRIPT, "utf8");
  const written = [...new Set([...script.matchAll(/result\$diagnostics\$([a-z_]+)/gu)].map((match) => match[1]!))].sort();
  const declared = new Set<string>([...PATIENT_COUNT_DIAGNOSTICS, ...STATISTIC_DIAGNOSTICS]);
  assert.deepEqual(written.filter((key) => !declared.has(key)), [], "declare each new diagnostic in PATIENT_COUNT_DIAGNOSTICS (rendered under the small-count rule) or as a statistic here");
  assert.ok(!/result\$diagnostics\[\[/u.test(script), "diagnostics are written by name, so each can be declared");
  // A count in a label goes through count_text; the extremes of a propensity score are single patients and are not kept.
  assert.doesNotMatch(script, /\(n=", (?!count_text\()/u);
  assert.doesNotMatch(script, /ps_range|range\(ps/u);
});

let seed = 7;
const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
/** Synthetic rows: `exposed` patients with the exposure, `events` of them with the outcome; no real data. */
const cohort = (n: number, exposed: number, exposedEvents: number, extra: (index: number, isExposed: boolean) => Record<string, unknown> = () => ({})): Array<Record<string, unknown>> =>
  Array.from({ length: n }, (_, index) => {
    const isExposed = index < exposed;
    return { analysis_id: String(index), exposure: isExposed, outcome: isExposed ? index < exposedEvents : random() < 0.25, covariate_0: Math.round(40 + 50 * random()), ...extra(index, isExposed) };
  });

/** Everything of a result that a person reads: estimate labels, warnings, figure titles and every table. */
const scan = (result: StudyMethodResult) => {
  const text = [...result.estimates.map(({ label }) => label), ...result.warnings, ...result.figures.map(({ title }) => title)].join("\n");
  const tables = Object.values(result.tables).filter((rows) => rows.length).map((rows) => [Object.keys(rows[0]!), ...rows.map((row) => Object.values(row).map((value) => String(value ?? "")))]);
  return [...findInText(text), ...tables.flatMap(findInTable)];
};

test("R labels, warnings and tables never print a count from 1 to 9, and result.json keeps no single patient's propensity score", { timeout: 300_000 }, async () => {
  const executor = new RStudyMethodExecutor({ timeout_ms: 120_000 });
  const base = await mkdtemp(join(tmpdir(), "small-counts-r-"));
  const run = async (name: string, rows: Array<Record<string, unknown>>, config: Omit<StudyMethodConfig, "covariates"> & { covariates?: string[] }): Promise<StudyMethodResult> => {
    const result = await executor.run(rows, { covariates: ["covariate_0"], ...config }, join(base, name));
    assert.equal(result.status, "completed", `${name}: ${result.error ?? ""}`);
    const hits = scan(result);
    assert.deepEqual(hits, [], `${name}: ${hits.map(({ rule, text }) => `[${rule}] ${text}`).join("; ")}`);
    const file = await readFile(join(base, name, "result.json"), "utf8");
    assert.doesNotMatch(file, /n=[1-9](?!\d)/u, `${name}: result.json`);
    assert.doesNotMatch(file, /ps_range/u, `${name}: result.json`);
    return result;
  };
  try {
    // A two-group comparison with 6 exposed patients: each group's rate is labelled with its size.
    const unadjusted = await run("unadjusted", cohort(200, 6, 2), { method_id: "tests.unadjusted", outcome_type: "binary" });
    const groups = unadjusted.estimates.filter(({ term }) => term.startsWith("group:")).map(({ label }) => label);
    assert.ok(groups.includes("exposure (n=<10)") && groups.some((label) => /^no exposure \(n=194\)$/u.test(label)), groups.join(", "));
    // The table of the outcome by group follows the same rule: the 6-patient group's size and events show as <10.
    const table = JSON.stringify(unadjusted.tables.group_outcomes);
    assert.match(table, /"n":"<10"/u); assert.ok(unadjusted.figures.some(({ kind }) => kind === "group_outcomes"));
    // Group means of a continuous outcome across three levels, one of them with 5 patients.
    const levels = await run("kruskal", cohort(150, 0, 0, (index) => ({ exposure: index < 5 ? "rare" : index % 2 ? "a" : "b", outcome: 50 + 10 * random() })), { method_id: "tests.unadjusted", outcome_type: "continuous" });
    assert.ok(levels.estimates.some(({ label }) => label === "rare (n=<10)"));
    // The researcher's group order is kept in the group table (not sorted as text).
    const ordered = await run("ordered", cohort(150, 0, 0, (index) => ({ exposure: index % 3 === 0 ? "<30" : index % 3 === 1 ? "30-60" : ">60", outcome: 50 + 10 * random() })), { method_id: "tests.unadjusted", outcome_type: "continuous", group_order: ["<30", "30-60", ">60"] });
    assert.deepEqual((ordered.tables.group_outcomes ?? []).map(({ group }) => group), ["<30", "30-60", ">60"]);
    // Sparse data: 8 exposed patients, 2 with the outcome, and 3 rows missing the adjustment variable.
    const sparse = await run("firth", cohort(300, 8, 2, (index) => (index >= 297 ? { covariate_0: null } : {})), { method_id: "regression.adjusted", outcome_type: "binary" });
    const firth = sparse.estimates.find(({ term }) => term === "exposure_firth");
    assert.match(firth?.label ?? "", /sparse data; <10 events exposed \/ \d{2,} unexposed\)$/u);
    assert.ok(sparse.warnings.includes("<10 of 300 rows with missing model variables were excluded (complete-case analysis)."), sparse.warnings.join(" | "));
    assert.equal(sparse.tables.table1![0]!.exposed, "<10");
    // The exact count stays in result.json for the checks; the reports render it under the same rule.
    assert.equal(typeof sparse.diagnostics.events, "number");
    // Survival with 8 exposed patients: the number at risk is a count.
    const survival = await run("cox", cohort(240, 8, 0, (index, isExposed) => ({ time: 5 + ((index * 7) % 60), event: isExposed ? index % 2 : Number(random() < 0.4) })), { method_id: "survival.cox", outcome_type: "time_to_event" });
    assert.ok(survival.tables.number_at_risk!.some(({ at_risk }) => at_risk === "<10"));
    // A description whose "yes" group has 4 patients.
    const described = await run("describe", cohort(120, 4, 1, (index) => ({ characteristic_0: index % 9 ? 60 + (index % 30) : null })), { method_id: "descriptive.summary", outcome_type: "binary", characteristics: ["characteristic_0"], covariates: [] });
    assert.equal(described.tables.table1![0]!.exposed, "<10");
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("the propensity-score spread of each group leaves at least 10 patients beyond each end, or is not reported", { timeout: 300_000 }, async () => {
  const executor = new RStudyMethodExecutor({ timeout_ms: 120_000 });
  const base = await mkdtemp(join(tmpdir(), "small-counts-ps-"));
  try {
    const spread = (result: StudyMethodResult, group: "exposed" | "unexposed") => result.diagnostics[`ps_spread_${group}`] as { percentiles: number[]; values: number[] } | undefined;
    // 40 exposed of 1,040: the exposed group's 1st and 99th percentiles move in to the 25th and 75th; the other group keeps the 1st and 99th.
    const rows = cohort(1040, 40, 8, (_, isExposed) => ({ covariate_0: Math.round((isExposed ? 60 : 50) + 30 * random()) }));
    const weighted = await executor.run(rows, { method_id: "treatment.iptw", outcome_type: "binary", covariates: ["covariate_0"] }, join(base, "iptw"));
    assert.equal(weighted.status, "completed", weighted.error ?? "");
    assert.deepEqual(spread(weighted, "exposed")?.percentiles, [25, 75]);
    assert.deepEqual(spread(weighted, "unexposed")?.percentiles, [1, 99]);
    const [low, high] = spread(weighted, "exposed")!.values;
    assert.ok(low! > 0 && low! <= high! && high! < 1);
    assert.ok(!("ps_range_exposed" in weighted.diagnostics) && !("ps_range_unexposed" in weighted.diagnostics));
    // 15 exposed: too few to leave 10 beyond each end, so no spread is reported for them.
    const few = await executor.run(cohort(600, 15, 3), { method_id: "treatment.iptw", outcome_type: "binary", covariates: ["covariate_0"] }, join(base, "few"));
    assert.equal(few.status, "completed", few.error ?? "");
    assert.equal(spread(few, "exposed"), undefined);
    assert.deepEqual(spread(few, "unexposed")?.percentiles, [1.7, 98.3]);
  } finally { await rm(base, { recursive: true, force: true }); }
});
