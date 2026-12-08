import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { buildFrames, compileStudyPlans, nearestAnswerableFrames, REFORMULATION_RULES, type FrameExtraction, type FramingAim, type SlotCategory, type StudyFrame, type StudyType } from "../index.js";

// The nearest answerable question: an aim of an excluded study type is rewritten by rules on its type and structured fields.
// Synthetic questions only (none is a client's question); each rule is checked on several populations, exposures, outcomes and
// modifiers, so no rule can lean on the words of one question.

const frameSetSchema = JSON.parse(readFileSync(new URL("../../../../contracts/study-framing/study-frame.schema.json", import.meta.url), "utf8")) as object;
const validateFrameSet = new Ajv2020({ strict: true, allErrors: true }).compile(frameSetSchema);

/** The release's scope in pilot 2: every type except dose-response, effect modification and mediation. */
const ALLOWED: StudyType[] = ["descriptive", "group_comparison", "association", "treatment_effect", "time_to_event", "longitudinal_change", "prediction"];

const extraction = (overrides: Partial<FrameExtraction>): FrameExtraction => ({
  goal: "evaluate_treatment", outcome_kind: "event", dose_question: false, population: "", exposure: "", exposure_categories: [], comparator: "",
  outcomes: [], composite_outcome: "", modifiers: [], mediators: [], predictors: [], time_window: "", ...overrides,
});

/** Frames as the framing service leaves them: built by rule, then slots labelled as the normalizer would (English label, data category). */
const framed = (question: string, aim: FramingAim, overrides: Partial<FrameExtraction>, labels: Record<string, [string, SlotCategory]> = {}): StudyFrame[] => {
  const frames = buildFrames({ question, sub_question: question, first_id: 1, aim, extraction: extraction(overrides) });
  const label = (slot: StudyFrame["population"]): void => { const known = slot && labels[slot.text]; if (slot && known) slot.normalized = { label_en: known[0], category: known[1] }; };
  for (const frame of frames) { label(frame.population); label(frame.exposure); label(frame.outcome); frame.modifiers.forEach(label); frame.mediators.forEach(label); }
  return frames;
};
const rewrite = (frame: StudyFrame) => nearestAnswerableFrames(frame, ALLOWED);
const summary = (frame: StudyFrame) => ({ type: frame.study_type, status: frame.status, subgroup: frame.subgroup?.level, modifiers: frame.modifiers.length, mediators: frame.mediators.length, rules: frame.reformulation?.rules });
const INTERACTION_NOTE = { zh: "没有做交互检验，不能据此断定各组效果不同", en: "no interaction test, so this does not show that the effect differs" };

test("effect modification by sex: the overall effect of the same treatment, then the effect among women and among men", () => {
  const question = "慢性阻塞性肺病患者使用吸入糖皮质激素与不使用相比，再入院风险是否因性别而不同？";
  const [refused] = framed(question, "effect_modification", { population: "慢性阻塞性肺病患者", exposure: "吸入糖皮质激素", comparator: "不使用", outcomes: ["再入院"], modifiers: ["性别"] },
    { 慢性阻塞性肺病: ["Chronic obstructive pulmonary disease", "diagnosis"], 吸入糖皮质激素: ["Inhaled corticosteroids", "medication"], 再入院: ["Readmission", "outcome"], 性别: ["Sex", "demographic"] });
  assert.equal(refused!.study_type, "effect_modification");
  const rewrites = rewrite(refused!);
  assert.deepEqual(rewrites.map(({ frame }) => summary(frame)), [
    { type: "treatment_effect", status: "ready", subgroup: undefined, modifiers: 0, mediators: 0, rules: ["effect_modification.overall_effect"] },
    { type: "treatment_effect", status: "ready", subgroup: { kind: "sex", value: "F" }, modifiers: 0, mediators: 0, rules: ["effect_modification.within_each_level"] },
    { type: "treatment_effect", status: "ready", subgroup: { kind: "sex", value: "M" }, modifiers: 0, mediators: 0, rules: ["effect_modification.within_each_level"] },
  ]);
  assert.deepEqual(rewrites.map(({ priority }) => priority), [0, 1, 1]);
  const [overall, women] = rewrites.map(({ frame }) => frame);
  assert.deepEqual({ ...overall!.reformulation, label: undefined, note: undefined, rules: undefined }, { from_frame_id: "f1", original_study_type: "effect_modification", original_sub_question: question, label: undefined, note: undefined, rules: undefined });
  assert.equal(overall!.reformulation!.label.zh, "整体效应，不按“性别”分组");
  assert.match(overall!.reformulation!.note.zh, /本版本不做这种检验/u);
  assert.ok(women!.reformulation!.note.zh.includes(`按“性别”分别估计；${INTERACTION_NOTE.zh}`), women!.reformulation!.note.zh);
  assert.ok(women!.reformulation!.note.en.includes(INTERACTION_NOTE.en), women!.reformulation!.note.en);
  assert.equal(women!.reformulation!.label.zh, "仅在女性中估计");
  // Each rewrite reads as its own question, in the question's language, and keeps the refused aim's slots.
  assert.equal(women!.sub_question, "慢性阻塞性肺病患者中，吸入糖皮质激素与不使用相比对再入院的效应（仅在女性中估计）");
  assert.equal(women!.exposure!.text, "吸入糖皮质激素");
  assert.equal(women!.outcome!.text, "再入院");
  assert.ok(validateFrameSet({ schema_version: "1.0.0", original_question: question, frames: [refused, ...rewrites.map(({ frame }) => frame)] }), JSON.stringify(validateFrameSet.errors));
});

test("effect modification by a yes/no diagnosis: overall, then with and without the condition (English question)", () => {
  const question = "In patients with heart failure, does the effect of loop diuretics on 30-day mortality differ between patients with and without chronic kidney disease?";
  const [refused] = framed(question, "effect_modification", { population: "patients with heart failure", exposure: "loop diuretics", comparator: "no loop diuretics", outcomes: ["30-day mortality"], modifiers: ["chronic kidney disease"] },
    { "patients with heart failure": ["Heart failure", "diagnosis"], "loop diuretics": ["Loop diuretics", "medication"], "30-day mortality": ["Death", "outcome"], "chronic kidney disease": ["Chronic kidney disease", "diagnosis"] });
  const rewrites = rewrite(refused!);
  assert.deepEqual(rewrites.map(({ frame }) => frame.subgroup?.level ?? "overall"), ["overall", { kind: "condition", present: true }, { kind: "condition", present: false }]);
  assert.ok(rewrites.every(({ frame }) => frame.study_type === "treatment_effect" && frame.status === "ready"));
  assert.deepEqual(rewrites.map(({ frame }) => frame.reformulation!.label.en), ["overall effect, not split by chronic kidney disease diagnosis recorded", "estimated among patients with chronic kidney disease diagnosis recorded only", "estimated among patients without a recorded chronic kidney disease diagnosis only"]);
  assert.equal(rewrites[0]!.frame.reformulation!.label.zh, "整体效应，不按是否记录“chronic kidney disease”诊断分组");
  assert.equal(rewrites[2]!.frame.sub_question, "Effect of loop diuretics vs no loop diuretics on 30-day mortality in patients with heart failure (estimated among patients without a recorded chronic kidney disease diagnosis only)");
  assert.ok(rewrites[1]!.frame.reformulation!.note.en.startsWith(`Estimated separately by chronic kidney disease diagnosis recorded; ${INTERACTION_NOTE.en}`));
  assert.match(rewrites[2]!.frame.reformulation!.note.en, /No recorded diagnosis does not mean the disease is absent/u);
  assert.match(rewrites[2]!.frame.reformulation!.note.zh, /未记录诊断不代表没有该疾病/u);
});

test("effect modification by a continuous modifier: only the overall effect, and the note says why it is not split", () => {
  const age = framed("脓毒症患者入ICU首日最高乳酸与院内死亡的关联是否随年龄而不同？", "effect_modification",
    { goal: "relate_factor", population: "脓毒症患者", exposure: "入ICU首日最高乳酸", outcomes: ["院内死亡"], modifiers: ["年龄"] },
    { 脓毒症: ["Sepsis", "diagnosis"], 乳酸: ["Lactate", "laboratory"], 院内死亡: ["In-hospital death", "outcome"], 年龄: ["Age", "demographic"] })[0]!;
  const bmi = framed("Among ICU patients on mechanical ventilation, is the hazard of death associated with early albumin modified by BMI?", "effect_modification",
    { goal: "relate_factor", outcome_kind: "time_to_event", population: "ICU patients on mechanical ventilation", exposure: "early albumin", outcomes: ["death"], modifiers: ["BMI"] },
    { albumin: ["Albumin", "laboratory"], death: ["Death", "outcome"], BMI: ["Body mass index", "vital_sign"] })[0]!;
  for (const [refused, type] of [[age, "association"], [bmi, "time_to_event"]] as const) {
    const rewrites = rewrite(refused);
    assert.equal(rewrites.length, 1, refused.sub_question);
    assert.equal(rewrites[0]!.frame.study_type, type);
    assert.equal(rewrites[0]!.frame.subgroup, undefined);
    assert.deepEqual(rewrites[0]!.frame.reformulation!.rules, ["effect_modification.overall_effect"]);
  }
  assert.match(rewrite(age)[0]!.frame.reformulation!.note.zh, /本版本只能按性别或有无某种疾病分别估计；“年龄”不属于这两类，所以只估计整体效应。$/u);
  assert.match(rewrite(bmi)[0]!.frame.reformulation!.note.en, /This version can estimate separately only by sex or by whether a condition is recorded; BMI is neither, so only the overall effect is estimated\.$/u);
  // A measured exposure keeps its summary (highest value in the first day); the rewrite is an association, not a treatment.
  assert.equal(rewrite(age)[0]!.frame.exposure!.aggregation, "maximum");
  assert.equal(rewrite(age)[0]!.frame.sub_question, "脓毒症患者中，入ICU首日最高乳酸与院内死亡的关联（整体效应，不按“年龄”分组）");
});

test("a modifier written as its levels or as a status is read as the variable: sex once, the condition by its own name", () => {
  // The levels of sex named as two modifiers ("男性", "女性"; "men", "women") are one variable, split once.
  const sexes = framed("肝硬化患者使用普萘洛尔与不使用相比，消化道出血在男性和女性中是否不同？", "effect_modification",
    { population: "肝硬化患者", exposure: "普萘洛尔", comparator: "不使用", outcomes: ["消化道出血"], modifiers: ["男性", "女性"] }, { 普萘洛尔: ["Propranolol", "medication"] })[0]!;
  assert.deepEqual(rewrite(sexes).map(({ frame }) => frame.subgroup?.level ?? "overall"), ["overall", { kind: "sex", value: "F" }, { kind: "sex", value: "M" }]);
  assert.equal(rewrite(sexes)[0]!.frame.reformulation!.label.zh, "整体效应，不按“性别”分组");
  // A condition written with both levels or as a status ("合并X与不合并X", "有无X", "X status") is the condition X.
  const cases: Array<[string, string, string, string]> = [
    ["合并慢性阻塞性肺病与不合并慢性阻塞性肺病", "COPD status", "慢性阻塞性肺病", "COPD"],
    ["有无慢性阻塞性肺病", "Presence of COPD", "慢性阻塞性肺病", "COPD"],
    ["COPD status", "COPD status", "COPD", "COPD"],
    ["with or without COPD", "COPD", "COPD", "COPD"],
  ];
  for (const [modifier, label, shown, concept] of cases) {
    const question = `社区获得性肺炎患者使用大环内酯类与不使用相比，死亡在${modifier}的患者中是否不同`;
    // The framing keeps the condition in the slot (the normalizer labels it), and the phrase as written beside it.
    const refused = framed(question, "effect_modification", { population: "社区获得性肺炎患者", exposure: "大环内酯类", comparator: "不使用", outcomes: ["死亡"], modifiers: [modifier] }, { [shown]: [label, "diagnosis"] })[0]!;
    assert.deepEqual([refused.modifiers[0]!.text, refused.modifiers[0]!.qualified_text], [shown, modifier], modifier);
    const [overall, withCondition, without] = rewrite(refused).map(({ frame }) => frame);
    assert.deepEqual([withCondition!.subgroup!.variable, without!.subgroup!.level], [{ text: shown, label_en: concept }, { kind: "condition", present: false }], modifier);
    assert.equal(overall!.reformulation!.label.zh, `整体效应，不按是否记录“${shown}”诊断分组`, modifier);
    assert.equal(withCondition!.subgroup!.label.zh, `记录了“${shown}”诊断的患者`, modifier);
    assert.equal(withCondition!.reformulation!.note.zh, `按是否记录“${shown}”诊断分别估计；${INTERACTION_NOTE.zh}。未记录诊断不代表没有该疾病，诊断记录可能不完整。`, modifier);
  }
  // An aim saved before the framing kept the condition alone (re-analysis) still names and restricts by the condition.
  const saved = framed("社区获得性肺炎患者使用大环内酯类与不使用相比，死亡在合并糖尿病与不合并糖尿病的患者中是否不同", "effect_modification",
    { population: "社区获得性肺炎患者", exposure: "大环内酯类", comparator: "不使用", outcomes: ["死亡"], modifiers: ["糖尿病"] })[0]!;
  saved.modifiers = [{ text: "合并糖尿病与不合并糖尿病", verbatim: true, normalized: { label_en: "Diabetes status", category: "diagnosis" } }];
  assert.deepEqual(rewrite(saved)[1]!.frame.subgroup, { variable: { text: "合并糖尿病与不合并糖尿病", label_en: "Diabetes" }, level: { kind: "condition", present: true }, label: { zh: "记录了“糖尿病”诊断的患者", en: "patients with Diabetes diagnosis recorded" } });
  // An English question names sex in English and in Chinese plainly.
  const english = framed("Does the effect of beta blockers on death differ by gender?", "effect_modification", { exposure: "beta blockers", outcomes: ["death"], modifiers: ["gender"] }, { "beta blockers": ["Beta blockers", "medication"] })[0]!;
  assert.deepEqual(rewrite(english).map(({ frame }) => [frame.reformulation!.label.zh, frame.reformulation!.label.en]), [
    ["整体效应，不按“性别”分组", "overall effect, not split by sex"], ["仅在女性中估计", "estimated among women only"], ["仅在男性中估计", "estimated among men only"],
  ]);
});

test("effect modification of a change in a measurement: the overall change, typed as a longitudinal change", () => {
  const [refused] = framed("糖尿病患者使用二甲双胍后血糖变化在男女之间是否不同？", "effect_modification",
    { population: "糖尿病患者", exposure: "二甲双胍", outcome_kind: "change_over_time", outcomes: ["血糖变化"], modifiers: ["男女"] },
    { 二甲双胍: ["Metformin", "medication"], 血糖变化: ["Glucose", "laboratory"] });
  const rewrites = rewrite(refused!);
  assert.deepEqual(rewrites.map(({ frame }) => [frame.study_type, frame.subgroup?.level.kind ?? "overall"]), [["longitudinal_change", "overall"], ["longitudinal_change", "sex"], ["longitudinal_change", "sex"]]);
});

test("a sex modifier in a population of one sex, or a condition the population already has, is not split", () => {
  const women = framed("房颤女性患者使用华法林与不使用相比卒中风险是否因性别而不同？", "effect_modification",
    { population: "房颤女性患者", exposure: "华法林", comparator: "不使用", outcomes: ["卒中"], modifiers: ["性别"] }, { 华法林: ["Warfarin", "medication"] })[0]!;
  assert.equal(women.population!.qualified_text ?? women.population!.text, "房颤女性患者");
  const same = framed("糖尿病患者使用他汀与不使用相比，心肌梗死风险在有无糖尿病的患者之间是否不同？", "effect_modification",
    { population: "糖尿病", exposure: "他汀", comparator: "不使用", outcomes: ["心肌梗死"], modifiers: ["糖尿病"] }, { 糖尿病: ["Diabetes mellitus", "diagnosis"], 他汀: ["Statins", "medication"] })[0]!;
  for (const refused of [women, same]) assert.deepEqual(rewrite(refused).map(({ frame }) => frame.subgroup), [undefined], refused.sub_question);
});

test("dose-response: use vs no use of the same treatment on the same outcome, the dose words removed", () => {
  const zh = framed("脓毒性休克患者去甲肾上腺素剂量与28天死亡的关系", "main",
    { goal: "relate_factor", dose_question: true, population: "脓毒性休克患者", exposure: "去甲肾上腺素剂量", outcomes: ["28天死亡"] },
    { 去甲肾上腺素剂量: ["Norepinephrine dose", "medication"], "28天死亡": ["Death", "outcome"] })[0]!;
  const en = framed("Is a higher cumulative dose of vancomycin associated with acute kidney injury in ICU patients?", "main",
    { goal: "relate_factor", dose_question: true, population: "ICU patients", exposure: "cumulative dose of vancomycin", outcomes: ["acute kidney injury"] },
    // The aggregation word is split off the phrase first; the normalizer labels what is left.
    { "dose vancomycin": ["Vancomycin", "medication"], "acute kidney injury": ["Acute kidney injury", "diagnosis"] })[0]!;
  assert.deepEqual([zh.study_type, en.study_type], ["dose_response", "dose_response"]);
  for (const [refused, exposure] of [[zh, "去甲肾上腺素"], [en, "vancomycin"]] as const) {
    const [use, ...others] = rewrite(refused);
    assert.equal(others.length, 0);
    assert.equal(use!.frame.study_type, "treatment_effect");
    assert.equal(use!.frame.exposure!.text, exposure);
    assert.equal(use!.frame.exposure!.aggregation, undefined);
    assert.equal(use!.frame.facets.dose_question, false);
    assert.deepEqual(use!.frame.comparator, { kind: "absence" });
    assert.deepEqual(use!.frame.reformulation!.rules, ["dose_response.use_vs_no_use"]);
  }
  assert.equal(rewrite(zh)[0]!.frame.reformulation!.note.zh, "比较用与不用“去甲肾上腺素”；没有分析剂量大小与结局的关系。");
  assert.equal(rewrite(zh)[0]!.frame.exposure!.normalized!.label_en, "Norepinephrine");
  assert.equal(rewrite(en)[0]!.frame.reformulation!.note.en, "Compares use vs no use of vancomycin; the dose is not analysed.");
  // The use-vs-no-use plan reads the drug as a yes/no exposure, not as an amount among the treated.
  const [plan] = compileStudyPlans(rewrite(en)[0]!.frame, en.sub_question);
  assert.deepEqual(plan!.study_spec.exposure_or_predictors?.[0]?.contrast, { kind: "binary_presence" });
  assert.ok(!JSON.stringify(plan!.study_spec.population ?? {}).includes("population.received"));
});

test("dose rewrite names the active comparator instead of claiming no treatment", () => {
  const [refused] = framed("Does the dose of vancomycin compared with linezolid affect mortality?", "main",
    { goal: "relate_factor", dose_question: true, exposure: "vancomycin dose", outcomes: ["mortality"] },
    { "vancomycin dose": ["Vancomycin dose", "medication"] });
  refused!.comparator = { kind: "active", text: "linezolid" };
  const [rewritten] = rewrite(refused!);
  assert.equal(rewritten!.frame.comparator?.text, "linezolid");
  assert.match(rewritten!.frame.reformulation!.label.en, /vancomycin vs linezolid/iu);
  assert.match(rewritten!.frame.reformulation!.note.en, /vancomycin vs linezolid/iu);
  assert.doesNotMatch(rewritten!.frame.reformulation!.note.en, /no use/iu);
  refused!.comparator = { kind: "active" };
  assert.deepEqual(rewrite(refused!), []);
});

test("dose-response of a measurement (no use to compare) is not rewritten", () => {
  const [refused] = framed("ICU患者每日液体平衡量与急性肾损伤的剂量反应关系", "main",
    { goal: "relate_factor", dose_question: true, population: "ICU患者", exposure: "每日液体平衡量", outcomes: ["急性肾损伤"] }, { 每日液体平衡量: ["Fluid balance", "laboratory"] });
  assert.equal(refused!.study_type, "dose_response");
  assert.deepEqual(rewrite(refused!), []);
});

test("mediation: the total effect of the exposure on the outcome, the mediated part not analysed", () => {
  const [refused] = framed("急性胰腺炎患者早期肠内营养对住院时长的影响有多少通过感染并发症实现？", "mediation",
    { goal: "relate_factor", outcome_kind: "value", population: "急性胰腺炎患者", exposure: "早期肠内营养", outcomes: ["住院时长"], mediators: ["感染并发症"] },
    { 肠内营养: ["Enteral nutrition", "intervention"], 住院时长: ["Length of stay", "outcome"], 感染并发症: ["Infection", "diagnosis"] });
  assert.equal(refused!.study_type, "mediation");
  const [total, ...others] = rewrite(refused!);
  assert.equal(others.length, 0);
  assert.equal(total!.frame.study_type, "association");
  assert.deepEqual(total!.frame.mediators, []);
  assert.equal(total!.frame.reformulation!.label.zh, "总效应，不分析经“感染并发症”的中介部分");
  assert.equal(total!.frame.reformulation!.note.en, "This is the total effect of Enteral nutrition on the outcome; how much of it goes through Infection (the mediated part) is not analysed.");
});

test("rules chain: a dose question asking about a modifier becomes use vs no use, overall and per sex", () => {
  const [refused] = framed("肝素剂量与出血风险的关系是否因性别而不同？", "effect_modification",
    { goal: "relate_factor", dose_question: true, exposure: "肝素剂量", outcomes: ["出血"], modifiers: ["性别"] }, { 肝素剂量: ["Heparin dose", "medication"] });
  assert.equal(refused!.study_type, "effect_modification");
  const rewrites = rewrite(refused!);
  assert.deepEqual(rewrites.map(({ frame }) => [frame.study_type, frame.subgroup?.level ?? null, frame.reformulation!.rules]), [
    ["treatment_effect", null, ["effect_modification.overall_effect", "dose_response.use_vs_no_use"]],
    ["treatment_effect", { kind: "sex", value: "F" }, ["effect_modification.within_each_level", "dose_response.use_vs_no_use"]],
    ["treatment_effect", { kind: "sex", value: "M" }, ["effect_modification.within_each_level", "dose_response.use_vs_no_use"]],
  ]);
  assert.match(rewrites[1]!.frame.reformulation!.note.zh, /没有做交互检验.*没有分析剂量大小/u);
  // No population was stated: the rewrite says so like any aim (not blocking), and reads as all adult patients.
  assert.equal(rewrites[0]!.frame.population, undefined);
  assert.equal(rewrites[0]!.frame.status, "ready");
});

test("an aim missing its exposure or outcome, or with a problem rewriting cannot fix, is not rewritten and does not throw", () => {
  const noExposure = framed("心力衰竭患者的再入院是否因性别而不同的疗效差异", "effect_modification", { population: "心力衰竭患者", outcomes: ["再入院"], modifiers: ["性别"] })[0]!;
  const noOutcome = framed("使用质子泵抑制剂的效果在有无肝硬化患者间是否不同", "effect_modification", { exposure: "质子泵抑制剂", modifiers: ["肝硬化"] })[0]!;
  const vague = framed("使用阿司匹林的疗效是否因性别而不同", "effect_modification", { exposure: "阿司匹林", outcomes: ["疗效"], modifiers: ["性别"] })[0]!;
  const absentData = structuredClone(framed("门诊患者使用二甲双胍与不使用相比死亡是否因性别而不同", "effect_modification", { population: "门诊患者", exposure: "二甲双胍", outcomes: ["死亡"], modifiers: ["性别"] })[0]!);
  absentData.ambiguities.unshift({ code: "NOT_IN_MIMIC", slot: "population", message: "outpatients are not in the data" });
  const bare: StudyFrame = { frame_id: "f9", sub_question: "?", study_type: "mediation", facets: { goal: "relate_factor", outcome_kind: "none", dose_question: false, has_modifier: false, has_mediator: true }, modifiers: [], mediators: [], predictors: [], assumptions: [], ambiguities: [], status: "needs_clarification" };
  for (const frame of [noExposure, noOutcome, vague, absentData, bare]) assert.deepEqual(rewrite(frame), [], frame.sub_question);
});

test("only excluded types are rewritten, a rewrite is never rewritten again, and a type without a rule gives none", () => {
  const [allowed] = framed("使用他汀与不使用相比的死亡差异", "main", { exposure: "他汀", comparator: "不使用", outcomes: ["死亡"] });
  assert.equal(allowed!.study_type, "treatment_effect");
  assert.deepEqual(rewrite(allowed!), []);
  const [modified] = framed("使用他汀的死亡风险是否因性别而不同", "effect_modification", { exposure: "他汀", outcomes: ["死亡"], modifiers: ["性别"] });
  const [first] = rewrite(modified!);
  assert.deepEqual(nearestAnswerableFrames({ ...first!.frame, study_type: "effect_modification" }, ALLOWED), []);
  // A release that leaves out prediction has no rule for it: nothing is invented.
  assert.equal(REFORMULATION_RULES.prediction, undefined);
  const [prediction] = framed("年龄和乳酸能否预测院内死亡", "main", { goal: "predict", predictors: ["年龄", "乳酸"], outcomes: ["院内死亡"] });
  assert.equal(prediction!.study_type, "prediction");
  assert.deepEqual(nearestAnswerableFrames(prediction!, ALLOWED.filter((type) => type !== "prediction")), []);
});

test("a rewrite of a type the release also leaves out is dropped, never returned as answerable", () => {
  const [refused] = framed("使用他汀的死亡风险是否因性别而不同", "effect_modification", { exposure: "他汀", outcomes: ["死亡"], modifiers: ["性别"] }, { 他汀: ["Statins", "medication"] });
  assert.deepEqual(nearestAnswerableFrames(refused!, ALLOWED.filter((type) => type !== "treatment_effect")), []);
});

test("a subgroup compiles to one more population condition: a sex, or a condition present or absent", () => {
  const [refused] = framed("In adults with pneumonia, does the effect of corticosteroids on in-hospital death differ by sex or by diabetes?", "effect_modification",
    { population: "adults with pneumonia", exposure: "corticosteroids", comparator: "no corticosteroids", outcomes: ["in-hospital death"], modifiers: ["sex", "diabetes"] },
    { "adults with pneumonia": ["Pneumonia", "diagnosis"], corticosteroids: ["Corticosteroids", "medication"], "in-hospital death": ["In-hospital death", "outcome"], sex: ["Sex", "demographic"], diabetes: ["Diabetes mellitus", "diagnosis"] });
  const rewrites = rewrite(refused!);
  // One overall effect; each modifier's levels on their own, never crossed.
  assert.deepEqual(rewrites.map(({ frame }) => frame.subgroup ? `${frame.subgroup.variable.text}:${JSON.stringify(frame.subgroup.level)}` : "overall"), [
    "overall", `sex:{"kind":"sex","value":"F"}`, `sex:{"kind":"sex","value":"M"}`, `diabetes:{"kind":"condition","present":true}`, `diabetes:{"kind":"condition","present":false}`,
  ]);
  const plans = rewrites.map(({ frame }) => compileStudyPlans(frame, refused!.sub_question)[0]!.study_spec);
  const leaf = (spec: (typeof plans)[number]) => JSON.stringify(spec.population?.criteria ?? {});
  assert.ok(!leaf(plans[0]!).includes("population.subgroup"));
  assert.match(leaf(plans[1]!), /"condition_id":"population.subgroup","source_text":"sex","kind":"category_comparison","concept":"Sex","operator":"in","values":\["F"\]/u);
  assert.match(leaf(plans[4]!), /"condition_id":"population.subgroup","source_text":"diabetes","kind":"concept","concept":"Diabetes mellitus","assertion":"absent"/u);
  assert.match(plans[1]!.population!.description, /subgroup: women$/u);
  assert.match(plans[4]!.population!.description, /subgroup: patients without a recorded diabetes diagnosis$/u);
  // Within one sex, sex is not an adjustment variable; within one diabetes level, it still is.
  assert.ok(!plans[1]!.covariates!.some(({ name }) => name === "Sex"));
  assert.ok(plans[3]!.covariates!.some(({ name }) => name === "Sex"));
  assert.equal(plans[0]!.effect_modifiers, undefined);
  assert.ok(validateFrameSet({ schema_version: "1.0.0", original_question: refused!.sub_question, frames: rewrites.map(({ frame }) => frame) }), JSON.stringify(validateFrameSet.errors));
});
