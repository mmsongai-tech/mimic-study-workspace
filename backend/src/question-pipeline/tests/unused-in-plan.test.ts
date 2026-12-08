import assert from "node:assert/strict";
import test from "node:test";
import { questionNumbers, unusedConcepts, unusedNumbers } from "../unused-in-plan.js";

const frame = (overrides: Record<string, unknown> = {}) => ({ frame_id: "f1", sub_question: "", study_type: "association", facets: {}, modifiers: [], mediators: [], predictors: [], assumptions: [], ambiguities: [], status: "ready", ...overrides }) as never;

test("numbers the researcher gives are cut-offs, bounds, ages and times, not parts of names", () => {
  assert.deepEqual(questionNumbers("按<4、4–12、>12 ×10^9/L分组").sort((a, b) => a - b), [4, 12]);
  assert.deepEqual(questionNumbers("使用β2受体激动剂与SGLT2抑制剂，2型糖尿病，Sepsis-3"), []);
  assert.deepEqual(questionNumbers("28天死亡率与入ICU首24小时乳酸>2 mmol/L").sort((a, b) => a - b), [2, 24, 28]);
});

test("a number no aim uses is reported; one the plan carries is not", () => {
  const question = "老年患者入院白细胞计数按<4、4–12、>12 ×10^9/L分组，院内死亡率有何不同";
  const quartiles = frame({ exposure: { text: "白细胞计数", verbatim: true } });
  assert.deepEqual(unusedNumbers(question, [quartiles], [{ time_windows: [{ end_offset: 24 }] }]).sort((a, b) => a - b), [4, 12]);
  const stated = frame({ exposure: { text: "白细胞计数", verbatim: true, groups: [{ label: "<4", upper: 4 }, { label: "4-12", lower: 4, upper: 12 }, { label: ">12", lower: 12 }] } });
  assert.deepEqual(unusedNumbers(question, [stated], []), []);
  // A number quoted only in an assumption does not count as used.
  const quoted = frame({ exposure: { text: "白细胞计数", verbatim: true }, assumptions: ["The groups stated (<4、4–12、>12) are not applied."] });
  assert.deepEqual(unusedNumbers(question, [quoted], []).sort((a, b) => a - b), [4, 12]);
});

test("the researcher's words copied into an aim do not count as the plan using their number", () => {
  // Round 7: "胰岛素后6小时内血钾的变化" was measured from 24 to 48 hours; the aim's copied text "6小时内" hid the unused 6.
  const question = "高钾血症患者使用胰岛素后6小时内血钾的变化，与未使用胰岛素者相比有何不同？";
  const copied = frame({ exposure: { text: "胰岛素", verbatim: true }, time_window: "6小时内" });
  assert.deepEqual(unusedNumbers(question, [copied], [{ time_windows: [{ start_offset: 24, end_offset: 48 }] }]), [6]);
  assert.deepEqual(unusedNumbers(question, [copied], [{ time_windows: [{ start_offset: 0, end_offset: 6 }] }]), [], "a plan measuring over 6 hours uses it");
});

test("a concept counts as left out only when every aim leaves it out", () => {
  const note = (terms: string) => `Named in the question but not part of this analysis: ${terms}. Check that this is intended (…).`;
  assert.deepEqual(unusedConcepts([frame({ assumptions: [note("atorvastatin, rosuvastatin")] })]), ["atorvastatin", "rosuvastatin"]);
  assert.deepEqual(unusedConcepts([frame({ assumptions: [note("Heart failure")] }), frame({ frame_id: "f2", assumptions: [note("Atrial fibrillation")] })]), [], "each outcome is used by another aim");
});
