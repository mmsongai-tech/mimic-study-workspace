import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineAssumption, mappingOptions } from "../../question-clarification/index.js";
import type { QuestionRunResult } from "../../question-pipeline/index.js";
import { checkPlanResult, FileResultCheckRulesRepository, type ColumnProfile } from "../../result-checks/index.js";
import { findInTable, findInText, markdownTables, textTables, type SmallCountHit } from "../../small-counts/tests/exposed-small-counts.js";
import { assessMethodReadiness, methodOptions } from "../../study-analysis/index.js";
import { buildFrames } from "../../study-framing/index.js";
import type { ProposedDefinition } from "../../variable-definitions/index.js";
import { buildReportDocument, renderMarkdown, renderText, writeQuestionReports, type ReportLanguage } from "../index.js";

/**
 * Review of 2026-11-11 (paper brief, "Disclosure"): the patient flow, R estimate labels and the diagnostics table printed exact
 * counts below 10. A synthetic run whose every count is small is rendered in every format and language, and each is scanned for a
 * count from 1 to 9 next to what it counts. All numbers are made up; none comes from MIMIC.
 */

const PYTHON = ".venv/bin/python3";
const rules = await new FileResultCheckRulesRepository(new URL("../../../../config/result-checks/result-checks.json", import.meta.url)).load();

const treatmentQuestion = "住院患者使用某罕见药与不用的死亡差异";
const [treatmentFrame] = buildFrames({ question: treatmentQuestion, sub_question: treatmentQuestion, first_id: 1, extraction: { goal: "evaluate_treatment", outcome_kind: "event", dose_question: false, population: "住院患者", exposure: "某罕见药", exposure_categories: [], comparator: "不用某罕见药", outcomes: ["死亡"], composite_outcome: "", modifiers: [], mediators: [], predictors: [], time_window: "" } });
const describeQuestion = "How many ICU patients with a rare syndrome received beta blockers, and what are their characteristics?";
const [describeFrame] = buildFrames({ question: describeQuestion, sub_question: describeQuestion, first_id: 2, extraction: { goal: "describe", outcome_kind: "none", dose_question: false, population: "ICU patients with a rare syndrome", exposure: "beta blockers", exposure_categories: [], comparator: "", outcomes: ["Lactate"], composite_outcome: "", modifiers: [], mediators: [], predictors: [], time_window: "" } });

/** The aggregate profile the checks read: small exposed group and few events. */
const profile = (exposed: number, events: number, n: number): ColumnProfile[] => [
  { column: "exposure", role: "exposure", label: "Rare drug", kind: "binary", n, missing: 0, distinct: 2, n_true: exposed },
  { column: "outcome", role: "outcome", label: "Death", kind: "binary", n, missing: 0, distinct: 2, n_true: events },
];
// Counts that reach text through other modules: a dictionary definition carried by few admissions, and readiness reasons.
const proposal = { definition: {} as ProposedDefinition["definition"], facts: { codes: 2, admissions: 4, rows: 9 } } satisfies ProposedDefinition;
const readiness = (method: ReturnType<typeof methodOptions>[number]) => ({ ...method, readiness: assessMethodReadiness(method, { rows: 8, outcome_type: "binary", events: 3, exposure_kind: "binary", exposure_group_sizes: [5, 3], covariates: 1, has_mediator: false, predictors: 0, has_time_to_event: false }) });

const smallRun = (outputDir: string): QuestionRunResult => {
  const treatmentEstimates = [
    { term: "exposure", label: "Rare drug (IPTW)", measure: "odds_ratio", estimate: 0.5, ci_low: 0.01, ci_high: 30, p_value: 0.6 },
    // R labels as the method library now writes them (study_methods.R count_text).
    { term: "exposure_firth", label: "Rare drug (Firth penalised likelihood, sparse data; <10 events exposed / 12 unexposed)", measure: "odds_ratio", estimate: 0.6, ci_low: 0.05, ci_high: 8, p_value: 0.7 },
    { term: "group:1", label: "1 (n=<10)", measure: "proportion", estimate: 0.3, ci_low: 0.05, ci_high: 0.7, p_value: null },
  ];
  const treatmentResult = { n_input: 26, n_analysed: 22, estimates: treatmentEstimates, diagnostics: { events_per_parameter: 1.5, effective_sample_size: 8.4 } };
  return {
    schema_version: "1.0.0", run_id: "question-run:small-counts", question: treatmentQuestion, created_at: "2026-11-11T00:00:00.000Z",
    versions: { study_spec_compiler: "1.0.0", method_registry: "1.0.0", model: "test-model" }, data_source: { id: "simulated", version: "test" },
    frame_set: { schema_version: "1.0.0", original_question: treatmentQuestion, frames: [treatmentFrame!, describeFrame!] },
    plans: [{
      plan_id: "f1", frame_id: "f1", status: "completed", stage_reached: "analysis", blockers: [], chosen_method: "treatment.iptw",
      study_spec: { schema_version: "1.0.0", intent_family: "treatment_effect", population: { description: "住院患者" }, exposure_or_predictors: [{ name: "Rare drug", role: "exposure", operational_definition: "Any Rare drug within 24 h." }], outcome: { name: "Death", role: "outcome", operational_definition: "Any death." }, covariates: [{ name: "Age", role: "covariate", operational_definition: "Age." }],
        assumptions: [defineAssumption({ term: "rare drug" }, proposal)] },
      // 60 assessed, 3 + 20 + 9 + 2 excluded before the cohort of 26, then 4 for missing adjustment variables: 22 used by the model.
      cohort: { rows: 26, analysis_units: 60, excluded_rows: 34, exclusion_reasons: { no_time_zero: 3, not_in_population: 20, not_first_eligible_unit_of_patient: 9, incomplete_required_variables: 2, incomplete_model_variables: 4 }, cohort_integrity_id: "sha256:cohort" },
      method_options: methodOptions("treatment_effect", "binary").map(readiness),
      quality: checkPlanResult({ intent: "treatment_effect", outcome_to_encounter_end: false, covariate_names: ["Age"], mapping: [], profile: profile(7, 3, 26), selection: { first_eligible_units: 28, missing_exposure_or_outcome: 2 }, result: treatmentResult }, rules),
      result: { method_id: "treatment.iptw", method_library_version: "1.4.0", status: "completed", output_dir: outputDir, ...treatmentResult,
        // Every count diagnostic R writes, each small; the statistics beside them are not counts.
        diagnostics: { events: 6, events_per_parameter: 1.5, matched_pairs: 8, treated_unmatched: 3, train_rows: 7, test_rows: 3, imputed_rows: 9, imputed_incomplete_rows: 2, effective_sample_size: 8.4, max_smd_after: 0.04, ps_spread_exposed: { percentiles: [40, 60], values: [0.2, 0.3] } },
        warnings: ["<10 of 26 rows with missing model variables were excluded (complete-case analysis)."],
        tables: {
          table1: [{ variable: "N", overall: "26", exposed: "<10", unexposed: "19", smd: null }, { variable: "Death", overall: "<10 (11.5%)", exposed: "<10 (14.3%)", unexposed: "<10 (10.5%)", smd: 0.1 }],
          number_at_risk: [{ time: 0, group: "exposure=1", at_risk: "<10", survival: 1 }, { time: 30, group: "exposure=0", at_risk: "12", survival: 0.8 }],
        },
        figures: [] },
    }, {
      plan_id: "f2", frame_id: "f2", status: "completed", stage_reached: "analysis", blockers: [], chosen_method: "descriptive.summary",
      study_spec: { schema_version: "1.0.0", intent_family: "association", index_time: { event: "ICU admission", selection_rule: "first ICU stay per patient" }, exposure_or_predictors: [{ name: "Beta blockers", role: "exposure", operational_definition: "Any recorded Beta blockers within the first 24 hours after the index time." }], characteristics: [{ name: "Lactate", role: "covariate", operational_definition: "Lactate as its variable definition specifies." }] },
      // 40 assessed, 33 outside the population leave 7, and 2 repeat stays leave a cohort of 5.
      cohort: { rows: 5, analysis_units: 40, excluded_rows: 35, exclusion_reasons: { not_in_population: 33, not_first_eligible_unit_of_patient: 2 }, cohort_integrity_id: "sha256:cohort2" },
      quality: checkPlanResult({ intent: "association", description: true, outcome_to_encounter_end: false, covariate_names: [], mapping: [], profile: [profile(2, 1, 5)[0]!], result: { n_input: 5, n_analysed: 5, estimates: [], diagnostics: {} } }, rules),
      result: { method_id: "descriptive.summary", method_library_version: "1.4.0", status: "completed", n_input: 5, n_analysed: 5, output_dir: outputDir, diagnostics: {}, warnings: [], figures: [],
        estimates: [{ term: "group:yes", label: "Beta blockers: yes (overall)", measure: "proportion", estimate: 0.4, ci_low: 0.05, ci_high: 0.85, p_value: null }],
        tables: { table1: [{ variable: "N", overall: "<10", exposed: "<10", unexposed: "<10", missing: "0" }, { variable: "Lactate", overall: "2.50 (1.00)", exposed: "2.20 (0.90)", unexposed: "2.80 (1.10)", missing: "<10" }] } },
    }],
    unanswered_frames: [], summary: { frames: 2, plans: 2, completed: 2, blocked: 0, failed: 0, needs_clarification: 0 }, model_audit: [],
  };
};

const SMALL_NOTE = { zh: "少于 10 的人数", en: "any count below 10" } as const;
const report = (hits: SmallCountHit[], where: string): string => `${where}: a small count is printed exactly:\n${hits.map(({ rule, text }) => `  [${rule}] …${text}…`).join("\n")}`;

/** The paragraphs and table cells of a Word file, read with the same Python runtime that wrote it. */
const docxContent = (path: string): { paragraphs: string[]; tables: string[][][] } => {
  const read = spawnSync(PYTHON, ["-c", "import sys, json, docx\nd = docx.Document(sys.argv[1])\nprint(json.dumps({'paragraphs': [p.text for p in d.paragraphs], 'tables': [[[c.text for c in r.cells] for r in t.rows] for t in d.tables]}))", path], { encoding: "utf8" });
  assert.equal(read.status, 0, read.stderr);
  return JSON.parse(read.stdout) as { paragraphs: string[]; tables: string[][][] };
};

test("no report format, in either language, prints a count from 1 to 9 next to what it counts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "small-counts-report-"));
  try {
    const run = smallRun(directory);
    const written = await writeQuestionReports(run, directory, { python_binary: existsSync(PYTHON) ? PYTHON : join(directory, "no-python") });
    for (const { language, markdown, text, docx } of written) {
      const md = await readFile(markdown, "utf8"); const txt = await readFile(text, "utf8");
      assert.deepEqual([...findInText(md), ...markdownTables(md).flatMap(findInTable)], [], report([...findInText(md), ...markdownTables(md).flatMap(findInTable)], `markdown ${language}`));
      assert.deepEqual([...findInText(txt), ...textTables(txt).flatMap(findInTable)], [], report([...findInText(txt), ...textTables(txt).flatMap(findInTable)], `text ${language}`));
      // Word: the file itself when the report runtime is installed, and always the document handed to it.
      const forWord = JSON.parse(await readFile(join(directory, `.report.${language}.json`), "utf8")) as { blocks: Array<{ kind: string; text?: string; items?: string[]; caption?: string; columns?: string[]; rows?: string[][] }> };
      const wordText = forWord.blocks.flatMap((block) => [block.text ?? "", ...(block.items ?? []), block.caption ?? ""]).join("\n");
      const wordHits = [...findInText(wordText), ...forWord.blocks.filter((block) => block.kind === "table").flatMap((block) => findInTable([block.columns!, ...block.rows!]))];
      assert.deepEqual(wordHits, [], report(wordHits, `Word input ${language}`));
      if (docx) {
        const content = docxContent(docx);
        const docxHits = [...findInText(content.paragraphs.join("\n")), ...content.tables.flatMap(findInTable)];
        assert.deepEqual(docxHits, [], report(docxHits, `docx ${language}`));
        assert.ok(content.paragraphs.some((paragraph) => paragraph.includes(SMALL_NOTE[language])), `docx ${language}: the small-count note`);
      }
      // Every format states the rule and that complementary suppression is not done.
      for (const content of [md, txt, wordText]) assert.ok(content.includes(SMALL_NOTE[language]) && /互补隐藏|complementary suppression/u.test(content), `${language}: the small-count note`);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("the small counts are there, shown as <10: the scan above is not empty-handed", () => {
  const md = (language: ReportLanguage) => renderMarkdown(buildReportDocument(smallRun("/figures"), language), "/runs");
  const en = md("en"); const zh = md("zh"); const text = renderText(buildReportDocument(smallRun("/figures"), "en"));
  // The patient flow: given counts and those derived by subtraction (remaining), before and after the cohort.
  assert.match(en, /Excluded \(no time zero \(for example no ICU stay\)\): <10 → remaining 57/u);
  assert.match(en, /Excluded \(not in the study population\): 33 → remaining <10/u);
  assert.match(en, /Excluded \(not the patient's first eligible ICU stay\): <10 → remaining <10/u);
  assert.match(en, /- Cohort: <10\n/u);
  assert.match(en, /Excluded \(missing adjustment variables\): <10/u);
  assert.match(zh, /排除（不属于目标人群）：33 → 剩余 <10/u);
  assert.match(zh, /进入队列: <10/u);
  // A description headlines how many patients it describes.
  assert.match(en, /<10 patients: Beta blockers: yes 40\.0%/u);
  assert.match(zh, /共 <10 例患者/u);
  // The diagnostics table: every count diagnostic, and a statistic beside them kept as it is.
  for (const key of ["events", "matched_pairs", "treated_unmatched", "train_rows", "test_rows", "imputed_rows", "imputed_incomplete_rows", "effective_sample_size"]) assert.match(en, new RegExp(`\\| ${key} \\| <10 \\|`, "u"), key);
  assert.match(en, /\| events_per_parameter \| 1\.50 \|/u);
  assert.match(text, /events +\| <10/u);
  // The propensity-score spread is a summary object; it is not printed as a number.
  assert.doesNotMatch(en, /ps_spread/u);
  // Checks, readiness reasons and assumption wording from their own modules.
  assert.match(en, /<10 exposed \/ 19 unexposed/u);
  assert.match(en, /Needs at least \d+ complete rows; <10 are available\./u);
  assert.match(zh, /目前 <10 个。/u);
  assert.match(en, /\(<10 admissions\), drafted by the platform/u);
  // The Chinese report reads "<10" where its templates expect a count, so the sentence is translated rather than left in English.
  assert.match(zh, /26 行中有 <10 行因模型变量缺失被排除（完整病例分析）。/u);
  assert.match(zh, /有效样本量 <10 \/ 22（/u);
});

test("the clarification offer of a dictionary definition hides a small number of admissions", async () => {
  const options = await mappingOptions({ role: "exposure", term: "rare drug", uncovered: [] }, async () => proposal);
  const define = options.find(({ option_id }) => option_id === "define")!;
  assert.match(define.label.en, /\(<10 admissions\)/u);
  assert.match(define.label.zh, /（<10 次住院）/u);
  assert.deepEqual([...findInText(define.label.en), ...findInText(define.label.zh)], []);
});
