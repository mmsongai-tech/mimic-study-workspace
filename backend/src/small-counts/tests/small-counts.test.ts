import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatCount, isSmallCount, SMALL_COUNT_THRESHOLD } from "../index.js";
import { findInTable, findInText, markdownTables, textTables } from "./exposed-small-counts.js";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

test("counts from 1 to 9 are shown as <10, zero as 0 and larger counts exactly", () => {
  assert.equal(SMALL_COUNT_THRESHOLD, 10);
  assert.deepEqual([0, 1, 5, 9, 10, 11, 1234, 123_456].map(formatCount), ["0", "<10", "<10", "<10", "10", "11", "1,234", "123,456"]);
  // An effective sample size is a fractional count: rounded, and hidden below 10 like any count.
  assert.deepEqual([0.4, 9.6, 540.2].map(formatCount), ["<10", "<10", "540"]);
  // Not a count at all: shown as a dash, never as a number.
  assert.deepEqual([null, undefined, Number.NaN, Number.POSITIVE_INFINITY, -3].map(formatCount), ["–", "–", "–", "–", "–"]);
  assert.deepEqual([0, 1, 9, 10].map(isSmallCount), [false, true, true, false]);
});

test("the scanner finds a small count next to what it counts, in sentences and in tables, in both languages", () => {
  // What the reports printed before the small-count rule reached them (review of 2026-11-11).
  const exposed = [
    "Excluded (had the outcome before the follow-up start (including earlier in the same admission)): 5 → remaining 615",
    "Excluded (not in the study population): 30 → remaining 7", "Cohort: 8", "Used by the model (complete data): 6",
    "Drug (Firth penalised likelihood, sparse data; 3 events exposed / 40 unexposed)", "yes (n=5)", "3 of 120 rows with missing model variables were excluded",
    "排除（不属于目标人群）：5 → 剩余 615", "进入队列: 8", "共 5 例患者：", "至少需要 20 例完整数据，目前 6 例。", "Define “x” as 3 dictionary entries (4 admissions)",
    "| events | 6 |", "events                 | 6", "Sex: F: 4 (12.5%)",
  ];
  for (const text of exposed) assert.ok(findInText(text).length > 0, `missed: ${text}`);
  // Numbers that are not counts of patients.
  const clean = [
    "MIMIC-IV Study Report", "Result checks (rules 1.1.0)", "f1 · Treatment effect study", "Q2 vs Q1", "P 0.004", "OR 0.720 (95% CI 0.550–0.940)",
    "(1 warning: outcome events)", "The question was framed into 2 aims and 2 analysis plans: 1 completed, 1 blocked, 0 failed, and 1 aims could not be analysed.",
    "Exposures and baseline factors are taken from the first 6 hours after time zero", "ICD-10 I50", "Drug (per 1 SD = 12.3)", "≥ 5 events",
    "Excluded (not in the study population): <10 → remaining 610", "Cohort: 0", "yes (n=<10)", "<10 (12.5%)", "1.5 events per parameter", "Alternative 1",
  ];
  for (const text of clean) assert.deepEqual(findInText(text), [], `false alarm: ${text}`);
  // A table cell that is only a count, under a count column or beside a count row.
  assert.equal(findInTable([["time", "group", "at_risk", "survival"], ["30", "exposure=1", "5", "0.9"]]).length, 1);
  assert.equal(findInTable([["Variable", "Overall", "Exposed"], ["N", "600", "7"]]).length, 1);
  assert.deepEqual(findInTable([["time", "group", "at_risk", "survival"], ["30", "exposure=1", "<10", "1"]]), []);
  // Tables are read back from each rendered format.
  assert.deepEqual(markdownTables("text\n\n| a | b |\n| --- | --- |\n| N | 5 |\n\nmore"), [[["a", "b"], ["N", "5"]]]);
  assert.deepEqual(textTables("Title\n-----\n\na   | b\n----+--\nN   | 5\n\nmore"), [[["a", "b"], ["N", "5"]]]);
});

/** Every TypeScript file below a directory, test files left out. */
const sources = async (directory: string): Promise<string[]> => (await readdir(join(ROOT, directory), { recursive: true }))
  .filter((name) => /\.tsx?$/u.test(name) && !/(^|\/)tests\//u.test(name) && !name.endsWith(".test.ts")).map((name) => join(directory, name));

test("every module that shows a count to a person formats it with the shared rule, the page included", async () => {
  // The places a patient count is rendered: reports, result checks, method readiness, clarification wording, variable checks, the page.
  const renderers = ["backend/src/study-report", "backend/src/result-checks", "backend/src/study-analysis", "backend/src/question-clarification", "backend/src/variable-definitions", "frontend/question-workspace-app/src"];
  const own: string[] = [];
  for (const directory of renderers) for (const file of await sources(directory)) {
    const text = await readFile(join(ROOT, file), "utf8");
    if (/toLocaleString\(|< ?10 \? "<10"/u.test(text)) own.push(file);
  }
  assert.deepEqual(own, [], "format counts with formatCount from backend/src/small-counts, not with a local toLocaleString or threshold");
  // The page's formatter is the backend rule itself, bundled into the page, not a copy that can drift.
  const utils = await readFile(join(ROOT, "frontend/question-workspace-app/src/lib/utils.ts"), "utf8");
  assert.match(utils, /export \{ formatCount \} from "\.\.\/\.\.\/\.\.\/\.\.\/backend\/src\/small-counts\/index\.ts";/u);
  assert.doesNotMatch(utils, /function formatCount/u);
});
