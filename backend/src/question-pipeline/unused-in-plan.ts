import type { StudyFrame } from "../study-framing/index.js";

/**
 * A last safety net between the question and the plan. Real-data tests found the same failure in many disguises: the model or a rule
 * dropped something the researcher wrote (a cut-off "≥300", groups "<4、4–12、>12", an age split "75", a drug "阿托伐他汀"), and the plan
 * answered a neighbouring question without saying so. Instead of guessing each disguise, the plan is compared with the question: a
 * number or a named concept the researcher wrote that no aim of the question uses is an open question, so the run waits for the
 * researcher instead of answering a different question. Question-level, because a question with several aims uses each outcome in one
 * aim only.
 */

const UNIT = String.raw`(?:mmol|mg|g\/|μmol|umol|µmol|meq|mmhg|×\s*10|x\s*10|10\^|10⁹|k\/|岁|years?|yrs?|y\b|hours?|hrs?|h\b|小时|天|日|days?|weeks?|周|months?|月|%|分\b|ng|pg|iu|u\/l|cells|个\/)`;
// A number the researcher gave as a cut-off, a group bound, an age, a time or a dose: after a comparison sign, before a unit, or as either
// end of a range ("4–12").
const NUMBER = new RegExp(String.raw`(?:[<>≤≥＜＞]=?\s*(\d+(?:\.\d+)?))|(\d+(?:\.\d+)?)\s*(?:[-–—~～至到]\s*(\d+(?:\.\d+)?)\s*)?(?=\s*${UNIT})`, "giu");
// Numbers that belong to names, not to the design: drug and receptor names (β2, H2, SGLT2, P2Y12), versions (Sepsis-3, CKD-EPI 2021),
// stages and types (2型糖尿病, type 2, stage 3).
const NAME_NUMBER = /(?:β|beta|h|sglt|p2y|glp-?|dpp-?|il-?|cd|sepsis-?|ckd-epi\s*|type\s*|stage\s*|nyha\s*|kdigo\s*)\s*\d+|\d+\s*(?:型|期|级|度)(?!\s*(?:小时|天|日))/giu;

export const questionNumbers = (question: string): number[] => {
  const masked = question.replace(NAME_NUMBER, " ");
  const found = new Set<number>();
  for (const match of masked.matchAll(NUMBER)) for (const value of [match[1], match[2], match[3]]) if (value !== undefined) found.add(Number(value));
  return [...found];
};

/**
 * Every number the plan carries in its own fields (not in sentences that only quote the question). In the aims only numbers count: an
 * aim's text fields copy the researcher's words ("6小时内"), so a number in them says nothing about whether the plan uses it (round 7:
 * "胰岛素后6小时内" was measured over 24 to 48 hours, and the copied "6小时内" hid it).
 */
const planNumbers = (frames: StudyFrame[], specs: unknown[]): Set<number> => {
  const numbers = new Set<number>();
  const visit = (value: unknown, key: string, textCounts: boolean): void => {
    if (/^(?:assumptions|sub_question|original_question|research_question|title|source_text|operational_definition|description|summary|message|reason)$/u.test(key)) return;
    if (typeof value === "number") { numbers.add(value); return; }
    if (typeof value === "string") { if (textCounts) for (const match of value.matchAll(/\d+(?:\.\d+)?/gu)) numbers.add(Number(match[0])); return; }
    if (Array.isArray(value)) { for (const item of value) visit(item, key, textCounts); return; }
    if (value && typeof value === "object") for (const [inner, item] of Object.entries(value)) visit(item, inner, textCounts);
  };
  visit(frames, "", false); visit(specs, "", true);
  // A window in hours also says its days and the reverse (a 28-day outcome is 672 hours).
  for (const value of [...numbers]) { numbers.add(value / 24); numbers.add(value * 24); }
  return numbers;
};

/** The numbers the researcher wrote that no aim of the plan uses. The default first-day window (24 h) is always in use. */
export const unusedNumbers = (question: string, frames: StudyFrame[], specs: unknown[]): number[] => {
  const used = planNumbers(frames, specs); used.add(24); used.add(1);
  return questionNumbers(question).filter((value) => ![...used].some((other) => Math.abs(other - value) < 1e-9));
};

const UNACCOUNTED = /^Named in the question but not part of this analysis: (.+?)\. Check that this is intended/u;
/** Concepts every aim of the question leaves out (one aim leaving out another aim's outcome is normal). */
export const unusedConcepts = (frames: StudyFrame[]): string[] => {
  const perFrame = frames.map((frame) => new Set(frame.assumptions.flatMap((line) => UNACCOUNTED.exec(line)?.[1]?.split(/,\s*/u) ?? [])));
  if (!perFrame.length) return [];
  return [...perFrame[0]!].filter((term) => perFrame.every((terms) => terms.has(term)));
};
