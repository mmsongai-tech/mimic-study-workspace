import { deriveStudyType, requiredSlots, type FrameAmbiguity, type FrameReformulation, type FrameSlot, type FrameSubgroup, type LocalizedText, type ReformulationRuleId, type StudyFrame, type StudyType } from "./domain/study-frame.js";
import { drugExposure, isSexVariable, modifierCondition, populationSex } from "./frame-rules.js";

/**
 * The nearest answerable question (public API of study-framing).
 *
 * An aim whose study type a release does not analyse is rewritten into the nearest aims of types it does analyse. The rules
 * read only the aim's study type and structured fields (facets, slots and their data categories), never the words of a
 * particular question, drug, population or outcome. The function is pure: no model, data or file access.
 *
 * Input: one framed aim and the study types the release analyses. Output: zero or more rewritten aims, each with
 * `reformulation` (the refused aim's id, type and sub-question, the rules applied, what it became and the caveat, in Chinese
 * and English), a plain sub-question of its own and `frame_id` still the refused aim's (the caller numbers them). No rewrite
 * when the aim is already allowed, is itself a rewrite, lacks an exposure or outcome, or has a problem rewriting cannot fix
 * (vague outcome, data MIMIC-IV lacks, an unread question). A rule's output of another excluded type is rewritten again by
 * that type's rules, up to three steps. Adding a rule is one entry in REFORMULATION_RULES.
 */

export interface NearestAnswerableAim {
  frame: StudyFrame;
  /** 0: the aim that answers most of the question (overall or total effect, use vs no use); 1: one subgroup of it. */
  priority: number;
}

interface RuleOutput { frame: StudyFrame; label: LocalizedText; note: LocalizedText }
export interface ReformulationRule { id: ReformulationRuleId; priority: number; apply(frame: StudyFrame): RuleOutput[] }

const HAN = /\p{Script=Han}/u;
const compact = (text: string): string => text.replaceAll(/\s+/gu, "").toLocaleLowerCase();
const zhQuoted = (text: string): string => `“${text}”`;
/** A slot's name in English: as written when the question is English, else its English label. */
const englishName = (slot: Pick<FrameSlot, "text" | "normalized">): string => HAN.test(slot.text) ? slot.normalized?.label_en ?? slot.text : slot.text;

// ---- How a modifier is named: sex, a yes/no condition (also written with both levels or as a status), anything else ------

/** The sex variable, also when the question names its levels as the modifiers ("男性", "女性"; "men", "women"). */
const SEX_LEVEL = /^(?:男性?|女性?|男女|men|women|males?|females?|man|woman)(?:患者|病人|人群|\s+patients)?$/iu;
const isSex = (slot: Pick<FrameSlot, "text" | "normalized">): boolean => isSexVariable(slot.text) || SEX_LEVEL.test(slot.text.trim()) || /^(?:sex|gender)$/iu.test(slot.normalized?.label_en ?? "");
/**
 * The condition a yes/no modifier names, without the words that state its levels: the framing already reduces "合并X与不合并X",
 * "有无X", "X status" (modifierCondition); a leading "with"/"without" and an English label's level words are removed here too.
 */
const LEVEL_WORDS_EN = /^(?:(?:with|having)\s+(?:and|or|vs\.?|versus)\s+without|presence\s+(?:or\s+absence\s+)?of|history\s+of|with|without)\s+|\s+(?:status|presence|history|\(yes\/no\)|yes\/no)$/giu;
const conditionCore = (text: string): string => {
  const core = modifierCondition(text).replace(LEVEL_WORDS_EN, "").trim();
  return core || text.trim();
};
const conditionLabel = (label: string): string => label.replace(LEVEL_WORDS_EN, "").trim() || label;
/** How a modifier is named in a rewrite's label and note. */
const modifierName = (slot: FrameSlot): LocalizedText => {
  if (isSex(slot)) return { zh: "“性别”", en: "sex" };
  if (slot.normalized?.category === "diagnosis") {
    const core = conditionCore(slot.text);
    return { zh: `是否记录${zhQuoted(core)}诊断`, en: HAN.test(core) ? `${conditionLabel(slot.normalized.label_en)} diagnosis recorded` : `${core} diagnosis recorded` };
  }
  return { zh: zhQuoted(slot.text), en: englishName(slot) };
};
/** The modifiers' names, each once. */
const named = (slots: FrameSlot[]): LocalizedText => {
  const names = [...new Map(slots.map(modifierName).map((name) => [name.zh, name] as const)).values()];
  return { zh: names.map(({ zh }) => zh).join("、"), en: names.map(({ en }) => en).join(", ") };
};

/** The type an aim takes once a facet is removed, as the framing types it: a drug exposure is a treatment comparison (asTreatmentQuestions). */
const retyped = (frame: StudyFrame): StudyFrame => {
  const treatment = drugExposure(frame) && !frame.facets.dose_question && (frame.facets.goal === "compare_groups" || frame.facets.goal === "relate_factor");
  const facets = treatment ? { ...frame.facets, goal: "evaluate_treatment" as const } : frame.facets;
  const assumptions = treatment ? [...frame.assumptions, "A drug named as the exposure is analysed as a treatment comparison, adjusted for illness severity, because the patients who receive a drug differ from those who do not."] : frame.assumptions;
  return { ...frame, facets, assumptions, study_type: deriveStudyType(facets) };
};

// ---- Modifiers whose levels a StudySpec states cleanly as a population condition (one entry per kind) -------------------

// ---- Modifiers whose levels a StudySpec states cleanly as a population condition (one entry per kind) -------------------

const SPLITTABLE_MODIFIERS: ReadonlyArray<{ kind: FrameSubgroup["level"]["kind"]; levels(modifier: FrameSlot, frame: StudyFrame): FrameSubgroup[] | undefined }> = [
  {
    kind: "sex",
    levels: (modifier, frame) => {
      if (!isSex(modifier)) return undefined;
      // A population of one sex already has a single level.
      if (frame.population && populationSex(frame.population.qualified_text ?? frame.population.text)) return undefined;
      const variable = { text: modifier.text, label_en: "Sex" };
      return [
        { variable, level: { kind: "sex", value: "F" }, label: { zh: "女性", en: "women" } },
        { variable, level: { kind: "sex", value: "M" }, label: { zh: "男性", en: "men" } },
      ];
    },
  },
  {
    kind: "condition",
    levels: (modifier, frame) => {
      if (modifier.normalized?.category !== "diagnosis") return undefined;
      const core = conditionCore(modifier.text);
      const label = conditionLabel(modifier.normalized.label_en);
      const english = HAN.test(core) ? label : core;
      // The population itself has the condition: one level only.
      const population = frame.population;
      if (population && [population.text, population.qualified_text, population.normalized?.label_en].some((text) => text && (compact(text) === compact(core) || compact(text) === compact(label)))) return undefined;
      const variable = { text: modifier.text, label_en: label };
      return [
        { variable, level: { kind: "condition", present: true }, label: { zh: `记录了${zhQuoted(core)}诊断的患者`, en: `patients with ${english} diagnosis recorded` } },
        { variable, level: { kind: "condition", present: false }, label: { zh: `未记录${zhQuoted(core)}诊断的患者`, en: `patients without a recorded ${english} diagnosis` } },
      ];
    },
  },
];
const levelsOf = (modifier: FrameSlot, frame: StudyFrame): FrameSubgroup[] | undefined => {
  for (const kind of SPLITTABLE_MODIFIERS) { const levels = kind.levels(modifier, frame); if (levels) return levels; }
  return undefined;
};

// ---- Exposure read as used or not (dose words and amounts removed) ------------------------------------------------------

const DOSE_WORDS = /(?:的)?(?:每日|日|累[积计]|总)?(?:剂量|用量|总量|药量)|(?:输注|给药|泵入)(?:速度|速率)|\d+(?:\.\d+)?\s*(?:mg|毫克|μg|mcg|微克|ug|g|克|单位|units?|IU)(?:\s*\/\s*(?:kg|d|day|h|hr|min|天|日|小时|分钟))*|\b(?:(?:daily|total|cumulative|average|mean)\s+)?(?:doses?|dosages?|dosing|amounts?)\b(?:\s+of\b)?|\binfusion\s+rates?\b(?:\s+of\b)?/giu;
const PRESENCE_CATEGORIES = new Set(["medication", "intervention"]);
const withoutDoseWords = (text: string): string => text.replace(DOSE_WORDS, " ").replace(/\s+/gu, " ").trim().replace(/^[的之,，、\s]+|[的之,，、\s]+$/gu, "");
/** The exposure as a yes/no treatment, or undefined when it is not one (a measurement has no "use"). */
const usedOrNot = (exposure: FrameSlot): FrameSlot | undefined => {
  const presence = (category: string | undefined): boolean => category === undefined || PRESENCE_CATEGORIES.has(category);
  if (!presence(exposure.normalized?.category) || !(exposure.categories_normalized ?? []).every(({ category }) => presence(category))) return undefined;
  const text = withoutDoseWords(exposure.text);
  if (text.replace(/[^\p{L}\p{N}]/gu, "").length < 2) return undefined;
  const { qualified_text: _qualified, aggregation: _aggregation, threshold: _threshold, normalized, ...rest } = exposure;
  return { ...rest, text, ...(normalized ? { normalized: { ...normalized, label_en: withoutDoseWords(normalized.label_en) || normalized.label_en } } : {}) };
};

// ---- The rules -----------------------------------------------------------------------------------------------------------

const OVERALL_EFFECT: ReformulationRule = {
  id: "effect_modification.overall_effect", priority: 0,
  apply: (frame) => {
    const by = named(frame.modifiers);
    const unsplit = frame.modifiers.filter((modifier) => !levelsOf(modifier, frame));
    const cannot = named(unsplit);
    return [{
      frame: retyped({ ...frame, modifiers: [], facets: { ...frame.facets, has_modifier: false } }),
      label: { zh: by.zh ? `整体效应，不按${by.zh}分组` : "整体效应，不分组", en: by.en ? `overall effect, not split by ${by.en}` : "overall effect, not split into groups" },
      note: {
        zh: `这是整体效应。原问题问的是效应${by.zh ? `是否因${by.zh}而不同` : "在不同患者之间是否不同"}，本版本不做这种检验。${unsplit.length ? `本版本只能按性别或有无某种疾病分别估计；${cannot.zh}不属于这两类，所以只估计整体效应。` : ""}`,
        en: `This is the overall effect. The question asked whether the effect differs ${by.en ? `by ${by.en}` : "between groups of patients"}; this version does not test that.${unsplit.length ? ` This version can estimate separately only by sex or by whether a condition is recorded; ${cannot.en} ${unsplit.length > 1 ? "are" : "is"} neither, so only the overall effect is estimated.` : ""}`,
      },
    }];
  },
};

const WITHIN_EACH_LEVEL: ReformulationRule = {
  id: "effect_modification.within_each_level", priority: 1,
  // Each splittable modifier on its own, each variable once (the two sexes named as two modifiers are one); never crossed.
  apply: (frame) => {
    if (frame.subgroup) return [];
    const split = new Set<string>();
    return frame.modifiers.flatMap((modifier) => {
      const levels = levelsOf(modifier, frame) ?? [];
      const variable = levels[0] ? `${levels[0].level.kind}:${levels[0].variable.label_en.toLocaleLowerCase()}` : "";
      if (!levels.length || split.has(variable)) return [];
      split.add(variable);
      const name = modifierName(modifier);
      return levels.map((subgroup) => ({
        frame: retyped({ ...frame, modifiers: [], facets: { ...frame.facets, has_modifier: false }, subgroup }),
        label: { zh: `仅在${subgroup.label.zh}中估计`, en: `estimated among ${subgroup.label.en} only` },
        note: { zh: `按${name.zh}分别估计；没有做交互检验，不能据此断定各组效果不同。${subgroup.level.kind === "condition" ? "未记录诊断不代表没有该疾病，诊断记录可能不完整。" : ""}`, en: `Estimated separately by ${name.en}; no interaction test, so this does not show that the effect differs.${subgroup.level.kind === "condition" ? " No recorded diagnosis does not mean the disease is absent; diagnosis records may be incomplete." : ""}` },
      }));
    });
  },
};

const USE_VS_NO_USE: ReformulationRule = {
  id: "dose_response.use_vs_no_use", priority: 0,
  apply: (frame) => {
    const exposure = frame.exposure ? usedOrNot(frame.exposure) : undefined;
    if (!exposure) return [];
    const stated = frame.comparator?.kind === "active" || frame.comparator?.kind === "absence";
    const comparator: StudyFrame["comparator"] = stated ? frame.comparator : { kind: "absence" };
    if (comparator?.kind === "active" && !comparator.text?.trim()) return [];
    const assumptions = stated ? frame.assumptions : [...frame.assumptions, `No comparator was stated; patients without “${exposure.text}” are assumed as the comparison group.`];
    const comparison = comparator?.kind === "active" ? comparator.text! : undefined;
    return [{
      frame: retyped({ ...frame, exposure, ...(comparator ? { comparator } : {}), assumptions, facets: { ...frame.facets, dose_question: false } }),
      label: comparison ? { zh: `${zhQuoted(exposure.text)}与${zhQuoted(comparison)}的比较`, en: `${englishName(exposure)} vs ${comparison}` } : { zh: `用与不用${zhQuoted(exposure.text)}的比较`, en: `use vs no use of ${englishName(exposure)}` },
      note: comparison ? { zh: `比较${zhQuoted(exposure.text)}与${zhQuoted(comparison)}；没有分析剂量大小与结局的关系。`, en: `Compares ${englishName(exposure)} vs ${comparison}; the dose is not analysed.` } : { zh: `比较用与不用${zhQuoted(exposure.text)}；没有分析剂量大小与结局的关系。`, en: `Compares use vs no use of ${englishName(exposure)}; the dose is not analysed.` },
    }];
  },
};

const TOTAL_EFFECT: ReformulationRule = {
  id: "mediation.total_effect", priority: 0,
  apply: (frame) => {
    const through = { zh: frame.mediators.map(({ text }) => zhQuoted(text)).join("、"), en: frame.mediators.map(englishName).join(", ") };
    const exposure = frame.exposure ? { zh: zhQuoted(frame.exposure.text), en: englishName(frame.exposure) } : { zh: "暴露", en: "the exposure" };
    return [{
      frame: retyped({ ...frame, mediators: [], facets: { ...frame.facets, has_mediator: false } }),
      label: { zh: through.zh ? `总效应，不分析经${through.zh}的中介部分` : "总效应，不分析中介部分", en: through.en ? `total effect, the part through ${through.en} not analysed` : "total effect, the mediated part not analysed" },
      note: { zh: `这是${exposure.zh}对结局的总效应；没有分析其中有多少通过${through.zh || "中介变量"}实现（中介部分）。`, en: `This is the total effect of ${exposure.en} on the outcome; how much of it goes through ${through.en || "the mediator"} (the mediated part) is not analysed.` },
    }];
  },
};

/** The rules per excluded study type. A type without an entry is not rewritten. */
export const REFORMULATION_RULES: Readonly<Partial<Record<StudyType, readonly ReformulationRule[]>>> = {
  effect_modification: [OVERALL_EFFECT, WITHIN_EACH_LEVEL],
  dose_response: [USE_VS_NO_USE],
  mediation: [TOTAL_EFFECT],
};

// ---- The function -------------------------------------------------------------------------------------------------------

/** Problems a rewrite keeps: rewriting the kind of analysis does not make a vague outcome, absent data or an unread question analysable. */
const NOT_FIXED_BY_REWRITING = new Set<FrameAmbiguity["code"]>(["VAGUE_OUTCOME", "QUESTION_NOT_READ", "MODEL_NOT_RESPONDING", "NOT_IN_MIMIC", "OUTCOME_NOT_MEASURABLE"]);
const MAX_STEPS = 3;

/** The rewritten aim's own sub-question, in the language of the refused one, from its slots and the label of the rewrite. */
const restatedSubQuestion = (frame: StudyFrame, label: LocalizedText, chinese: boolean): string => {
  const written = (slot: FrameSlot | undefined): string => slot ? slot.qualified_text ?? slot.text : "";
  const exposure = written(frame.exposure); const population = written(frame.population);
  const treatment = frame.facets.goal === "evaluate_treatment";
  const change = frame.facets.outcome_kind === "change_over_time";
  if (chinese) {
    const comparator = !treatment ? "" : frame.comparator?.text ? `与${frame.comparator.text}相比` : frame.comparator?.kind === "absence" ? "与不使用相比" : "";
    const outcome = change ? `${written(frame.outcome)}的变化` : written(frame.outcome);
    return `${population ? `${population}中，` : ""}${treatment ? `${exposure}${comparator}对${outcome}的效应` : `${exposure}与${outcome}的关联`}（${label.zh}）`;
  }
  const comparator = !treatment ? "" : frame.comparator?.text ? ` vs ${frame.comparator.text}` : frame.comparator?.kind === "absence" ? ` vs no ${exposure}` : "";
  const outcome = change ? `change in ${written(frame.outcome)}` : written(frame.outcome);
  return `${treatment ? "Effect" : "Association"} of ${exposure}${comparator} ${treatment ? "on" : "with"} ${outcome}${population ? ` in ${population}` : ""} (${label.en})`;
};

const present = (frame: StudyFrame, slot: ReturnType<typeof requiredSlots>[number]): boolean => {
  const value = frame[slot];
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
};

export const nearestAnswerableFrames = (refused: StudyFrame, allowed: readonly StudyType[]): NearestAnswerableAim[] => {
  if (allowed.includes(refused.study_type) || refused.reformulation || !refused.exposure || !refused.outcome) return [];
  if (refused.ambiguities.some(({ code, slot }) => NOT_FIXED_BY_REWRITING.has(code) || (code === "SLOT_MISSING" && (slot === "exposure" || slot === "outcome")))) return [];
  const { reformulated_into: _rewrites, ...start } = structuredClone(refused);
  type Step = { frame: StudyFrame; rules: ReformulationRuleId[]; labels: LocalizedText[]; notes: LocalizedText[]; priority: number };
  let pending: Step[] = [{ frame: start, rules: [], labels: [], notes: [], priority: 0 }];
  const reached: Step[] = [];
  for (let step = 0; step < MAX_STEPS && pending.length; step += 1) {
    const next: Step[] = [];
    for (const item of pending) {
      for (const rule of REFORMULATION_RULES[item.frame.study_type] ?? []) {
        for (const output of rule.apply(item.frame)) {
          const result = { frame: output.frame, rules: [...item.rules, rule.id], labels: [...item.labels, output.label], notes: [...item.notes, output.note], priority: Math.max(item.priority, rule.priority) };
          (allowed.includes(output.frame.study_type) ? reached : next).push(result);
        }
      }
    }
    pending = next;
  }
  const chinese = HAN.test(refused.sub_question);
  return reached.map(({ frame: rewritten, rules, labels, notes, priority }) => {
    const frame = structuredClone(rewritten);
    const label = { zh: labels.map(({ zh }) => zh).join("；"), en: labels.map(({ en }) => en).join("; ") };
    const note = { zh: notes.map(({ zh }) => zh).join(""), en: notes.map(({ en }) => en).join(" ") };
    // The refused aim's other reasons stay (an inferred phrase, an asymmetric comparator); missing elements are checked for the new type.
    const ambiguities = frame.ambiguities.filter(({ code }) => code !== "STUDY_TYPE_NOT_SUPPORTED" && code !== "SLOT_MISSING");
    for (const slot of requiredSlots(frame.study_type)) {
      if (!present(frame, slot)) ambiguities.push({ code: "SLOT_MISSING", slot, message: `A ${frame.study_type.replaceAll("_", " ")} study needs a ${slot.replace(/s$/u, "")}, but none was found in the question.` });
    }
    const blocking = ambiguities.some(({ code, slot }) => (code === "SLOT_MISSING" && slot !== "population") || code === "VAGUE_OUTCOME");
    const reformulation: FrameReformulation = { from_frame_id: refused.frame_id, original_study_type: refused.study_type, original_sub_question: refused.sub_question, rules, label, note };
    return { frame: { ...frame, sub_question: restatedSubQuestion(frame, label, chinese), ambiguities, status: blocking ? "needs_clarification" : "ready", reformulation }, priority };
  });
};
