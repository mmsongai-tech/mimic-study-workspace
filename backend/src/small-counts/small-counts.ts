/**
 * The small-count rule: how every number of patients (admissions, ICU stays, rows, events, matched pairs) is shown to a person.
 *
 * - 0 is shown as 0: "nobody" identifies no one, and a reader needs to tell it apart from a small group.
 * - 1 to 9 are shown as "<10".
 * - 10 or more are shown exactly, with thousands separators ("1,234"); a fractional count (an effective sample size) is rounded.
 * - A count derived from others (the patients excluded by a step, those remaining after it) is a count and follows the same rule.
 *
 * It applies to every place a count is rendered: the reports (Markdown, text and Word, Chinese and English), the result checks,
 * method readiness reasons, assumption sentences and the workspace page. The R method library applies the same rule to the
 * labels, warnings and tables it writes, with the threshold handed to it by the executor (study-analysis), so the two layers
 * cannot drift apart.
 *
 * What it does not do (stated in every report): complementary suppression. A small count can still be worked out from other
 * numbers that are shown, such as two totals that differ by it, a percentage and its denominator, or events per parameter.
 * Results come from MIMIC-IV and are shared only with credentialed users; this rule keeps small counts out of what they read.
 * Machine-readable result files (run.json, result.json) keep exact counts, which the checks need.
 */

/** Counts from 1 up to (not including) this number are shown as "<10". Fixed: a different value would split the rule between layers. */
export const SMALL_COUNT_THRESHOLD = 10;

/** True for a count that the rule hides: more than zero and below the threshold. */
export const isSmallCount = (value: number): boolean => Number.isFinite(value) && value > 0 && value < SMALL_COUNT_THRESHOLD;

/** A number of patients as a person may see it; "–" for a value that is not a count (missing, infinite or negative). */
export const formatCount = (value: number | null | undefined): string => {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return "–";
  if (isSmallCount(value)) return `<${SMALL_COUNT_THRESHOLD}`;
  return Math.round(value).toLocaleString("en-US");
};
