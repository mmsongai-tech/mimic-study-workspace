/**
 * Plan page order of automatically rewritten aims: the question's own aims first, then each refused part above the aims it
 * became; the refused part is then left out of the list of parts that could not be analysed. Synthetic frames only.
 *   node --import tsx --test frontend/question-workspace-app/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { aimSections, aimsOf, planSentence, rewrittenSources } from "../src/lib/domain.ts";
import { I18N } from "../src/lib/i18n.ts";
import type { FrameReformulation, StudyFrame } from "../src/lib/api-types.ts";

const frame = (frame_id: string, extra: Partial<StudyFrame> = {}): StudyFrame => ({
  frame_id, sub_question: `aim ${frame_id}`, study_type: "treatment_effect", facets: { goal: "evaluate_treatment", outcome_kind: "event", dose_question: false, has_modifier: false, has_mediator: false },
  population: { text: "慢性肾病患者", verbatim: true, normalized: { label_en: "Chronic kidney disease", category: "diagnosis" } },
  exposure: { text: "某药", verbatim: true, normalized: { label_en: "Drug", category: "medication" } }, comparator: { kind: "absence" },
  outcome: { text: "死亡", verbatim: true, normalized: { label_en: "Death", category: "outcome" } },
  modifiers: [], mediators: [], predictors: [], assumptions: [], ambiguities: [], status: "ready", ...extra,
});
const from = (source: string, label: string): FrameReformulation => ({ from_frame_id: source, original_study_type: "effect_modification", original_sub_question: `aim ${source}`, rules: ["effect_modification.within_each_level"], label: { zh: label, en: label }, note: { zh: "注意", en: "note" } });
const women = { variable: { text: "性别", label_en: "Sex" }, level: { kind: "sex" as const, value: "F" as const }, label: { zh: "女性", en: "women" } };

test("the question's own aims come first, then each refused part with the aims it was rewritten into", () => {
  const frames = [frame("f1"), frame("f2", { study_type: "effect_modification", status: "needs_clarification" }), frame("f3", { reformulation: from("f2", "overall") }), frame("f4", { subgroup: women, reformulation: from("f2", "women") })];
  const plans = ["f1", "f3", "f4"].map((frame_id) => ({ frame_id }));
  const aims = aimsOf(plans, frames, (plan) => plan);
  const sections = aimSections(aims, frames);
  assert.deepEqual(sections.map(({ source, aims: listed }) => [source?.frame_id ?? null, listed.map(({ aim, index }) => [aim.frame_id, index])]), [[null, [["f1", 0]]], ["f2", [["f3", 1], ["f4", 2]]]]);
  assert.deepEqual([...rewrittenSources(aims)], ["f2"]);
});

test("a question whose every part was rewritten starts with the first refused part", () => {
  const frames = [frame("f1", { study_type: "dose_response", status: "needs_clarification" }), frame("f2", { reformulation: from("f1", "use vs no use") })];
  const sections = aimSections(aimsOf([{ frame_id: "f2" }], frames, (plan) => plan), frames);
  assert.deepEqual(sections.map(({ source }) => source?.frame_id), ["f1"]);
});

test("an aim restricted to a subgroup names it with the population, in both languages", () => {
  const subgroup = frame("f4", { subgroup: women });
  assert.equal(planSentence(I18N.zh, "zh", { frame_id: "f4", study_spec: {} }, subgroup), "在慢性肾病患者（女性）中，比较某药与未使用某药者的死亡。");
  assert.match(planSentence(I18N.en, "en", { frame_id: "f4", study_spec: {} }, subgroup), /^Among Chronic kidney disease \(women\): Drug compared with .+ — Death\.$/u);
  assert.equal(planSentence(I18N.zh, "zh", { frame_id: "f1", study_spec: {} }, frame("f1")), "在慢性肾病患者中，比较某药与未使用某药者的死亡。");
});
