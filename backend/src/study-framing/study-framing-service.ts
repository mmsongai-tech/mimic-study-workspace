import { readFileSync } from "node:fs";
import type { StructuredChatAudit, StructuredChatPrompt, StructuredChatRequest } from "../model-output/index.js";
import { aimFromCues, buildFrames, drugExposure, dropDuplicateFrames, mergeHorizonFrames, parseThreshold, ratioParts, withOverallDoseResponse } from "./frame-rules.js";
import { ELDERLY, populationConjunction } from "./study-spec-compiler.js";
import { applyMeasuredConditions } from "./measured-conditions.js";
import { deriveStudyType, type FrameExtraction, type FrameSlot, type FramingAim, type SlotCategory, type StudyFrame, type StudyFrameSet } from "./domain/study-frame.js";

const loadSchema = (name: string): object => JSON.parse(readFileSync(new URL(`../../../contracts/study-framing/${name}`, import.meta.url), "utf8")) as object;
const SPLIT_SCHEMA = { id: "question-split", version: "1.0.0", json: loadSchema("question-split.schema.json") };
const EXTRACTION_SCHEMA = { id: "frame-extraction", version: "1.0.0", json: loadSchema("frame-extraction.schema.json") };

/** The only model capability this module needs; OpenAiCompatibleStructuredChatClient satisfies it. */
export interface StructuredModel { call<T>(request: StructuredChatRequest<T>): Promise<{ value: T; audit: StructuredChatAudit }> }

/** Optional English label and data category for a slot phrase; supplied by the mapping side at composition. */
export interface SlotNormalizer { normalize(input: { text: string; role: string }): Promise<{ label_en: string; category: SlotCategory; source?: "catalog" | "model" }> }

export class StudyFramingError extends Error {
  /** `failure_class`: the failing model call's class (MODEL_UNREACHABLE, MODEL_TIMEOUT, PROVIDER_HTTP_404, JSON_PARSE_FAILED, ...), when known. */
  constructor(readonly code: "FRAMING_MODEL_FAILED", message: string, readonly audits: StructuredChatAudit[], readonly failure_class?: string) { super(message); }
}

const trimmed = (value: string): string => value.trim();
const items = (values: string[]): string[] => [...new Set(values.map(trimmed).filter(Boolean))];

/** Removes empty list items and a composite name repeated among its own components; never adds meaning. */
export const sanitizeFrameExtraction = (value: unknown): unknown => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = { ...(value as Record<string, unknown>) };
  for (const key of ["population", "exposure", "comparator", "composite_outcome", "time_window"]) if (typeof record[key] === "string") record[key] = trimmed(record[key] as string);
  for (const key of ["exposure_categories", "outcomes", "modifiers", "mediators", "predictors"]) if (Array.isArray(record[key])) record[key] = items((record[key] as unknown[]).filter((item): item is string => typeof item === "string"));
  if (typeof record.composite_outcome === "string" && Array.isArray(record.outcomes)) record.outcomes = (record.outcomes as string[]).filter((item) => item !== record.composite_outcome);
  // In a group comparison the grouping variable is the exposure; recover it when the model copied an outcome there.
  const modifiers = record.modifiers as string[] | undefined; const outcomes = record.outcomes as string[] | undefined;
  if (record.goal === "compare_groups" && typeof record.exposure === "string" && outcomes?.includes(record.exposure) && modifiers?.length) {
    record.exposure = modifiers[0];
    record.modifiers = modifiers.slice(1);
  }
  return record;
};

/** Rules a schema cannot express; violations trigger one model repair turn. */
const HAN = /\p{Script=Han}/u;
export const frameExtractionProblems = (extraction: FrameExtraction, aim: FramingAim = "main", subQuestion?: string): string[] => {
  const problems: string[] = [];
  // Phrases are copied, never translated: a question without Chinese cannot yield Chinese phrases (a translated
  // phrase loses words, e.g. "patients admitted with diabetic ketoacidosis" became "患者").
  if (subQuestion && !HAN.test(subQuestion)) {
    const translated = [extraction.population, extraction.exposure, extraction.comparator, extraction.composite_outcome, extraction.time_window, ...extraction.outcomes, ...extraction.exposure_categories, ...extraction.modifiers, ...extraction.mediators, ...extraction.predictors].filter((phrase) => phrase && HAN.test(phrase));
    if (translated.length) problems.push(`copy phrases from the question in English without translating; these are not in the question: ${translated.map((phrase) => `"${phrase}"`).join(", ")}.`);
  }
  if (aim === "effect_modification" && !extraction.modifiers.length && extraction.goal !== "compare_groups") problems.push(`aim effect_modification needs the modifying factor in "modifiers".`);
  if (aim === "mediation" && !extraction.mediators.length) problems.push(`aim mediation needs every mediating variable in "mediators".`);
  const needsExposure = ["compare_groups", "relate_factor", "evaluate_treatment"].includes(extraction.goal);
  if (needsExposure && !extraction.exposure) problems.push(`goal ${extraction.goal} needs the exposure or grouping variable in "exposure".`);
  if ((needsExposure || extraction.goal === "predict") && !extraction.outcomes.length && !extraction.composite_outcome) problems.push(`goal ${extraction.goal} needs at least one item in "outcomes".`);
  if (extraction.goal === "predict" && extraction.outcome_kind === "none") problems.push(`goal predict needs an outcome_kind other than "none".`);
  if (extraction.exposure && extraction.outcomes.includes(extraction.exposure)) problems.push(`"${extraction.exposure}" cannot be both the exposure and an outcome.`);
  if (extraction.modifiers.includes(extraction.exposure) && extraction.exposure) problems.push(`"${extraction.exposure}" cannot be both the exposure and a modifier.`);
  return problems;
};

/**
 * A drug named as the exposure makes a treatment question whatever verb the question uses ("compare", "relate", "differ"):
 * the patients who receive a drug differ from those who do not, so the comparison must be adjusted for illness severity
 * and weighted, which a plain group comparison or interaction model does not do.
 */
export const asTreatmentQuestions = (frames: StudyFrame[]): void => {
  for (const frame of frames) {
    if (!drugExposure(frame) || frame.facets.dose_question || !["compare_groups", "relate_factor"].includes(frame.facets.goal)) continue;
    frame.facets = { ...frame.facets, goal: "evaluate_treatment" };
    frame.study_type = deriveStudyType(frame.facets);
    frame.assumptions = [...frame.assumptions, "A drug named as the exposure is analysed as a treatment comparison, adjusted for illness severity, because the patients who receive a drug differ from those who do not."];
  }
};

export class StudyFramingService {
  constructor(private readonly dependencies: {
    model: StructuredModel;
    /** `extraction_en` is used for sub-questions without Chinese: the Chinese-example prompt makes small models translate. */
    prompts: { split: StructuredChatPrompt; extraction: StructuredChatPrompt; extraction_en?: StructuredChatPrompt };
    normalizer?: SlotNormalizer;
    /** Defined ratio and formula variables: a name in the question finds its expression and parts. */
    /** The conditions or treatments a population phrase names, when it names at least two (see populationConcepts). */
    population_parts?: (text: string) => string[] | undefined;
    /** The known diagnosis concepts a phrase names (one or more), by the same rule as population_parts. */
    named_concepts?: (text: string) => string[] | undefined;
    /** The drugs (two or more) a sub-question names as written; a comparison of them is read as one exposure with those levels. */
    drug_names?: (text: string) => string[] | undefined;
    /** The catalogued drug a substance that is also a laboratory value names when it is given ("白蛋白" → Albumin), or undefined. */
    treatment_substance?: (text: string) => string | undefined;
    /** How many drugs the catalogued class a phrase names has ("镇静药物" → 4), or undefined when it names no class. */
    drug_class_size?: (text: string) => number | undefined;
    /** The catalogued drug or class a phrase names, by its English label ("氯吡格雷" → Clopidogrel), or undefined. */
    drug_label?: (text: string) => string | undefined;
    /** The pack's measured concept (laboratory value or vital sign) a phrase names exactly ("血钠" → Sodium), or undefined. */
    measured_concept?: (text: string) => string | undefined;
    formulas?: { find(text: string): { label_en: string; expression: string; parts: Array<{ name: string; label_en: string }>; unit?: string } | undefined };
    max_output_tokens?: number;
  }) {}

  async frame(question: string): Promise<{ frame_set: StudyFrameSet; audits: StructuredChatAudit[] }> {
    const original = question.trim();
    const audits: StructuredChatAudit[] = [];
    const call = async <T>(request: StructuredChatRequest<T>): Promise<T> => {
      try {
        const { value, audit } = await this.dependencies.model.call(request);
        audits.push(audit);
        return value;
      } catch (error) {
        const audit = (error as { audit?: StructuredChatAudit }).audit;
        if (audit) audits.push(audit);
        throw new StudyFramingError("FRAMING_MODEL_FAILED", `Study framing failed at ${request.stage}.`, audits, audit?.failure_class);
      }
    };
    const maxTokens = this.dependencies.max_output_tokens ?? 600;
    const split = await call<{ sub_questions: Array<{ text: string; aim: FramingAim }> }>({
      stage: "study_question_split", prompt: this.dependencies.prompts.split, schema: SPLIT_SCHEMA,
      input: { question: original }, max_output_tokens: maxTokens,
    });
    // A question without Chinese is framed from its own words: a small model that translates it into Chinese in the split
    // step makes every later phrase unverifiable against the question (the population then looks "inferred" and is dropped).
    const translatedSplit = !HAN.test(original) && split.sub_questions.some(({ text }) => HAN.test(text));
    const proposed = translatedSplit ? [{ text: original, aim: split.sub_questions[0]?.aim ?? "main" as FramingAim }] : split.sub_questions;
    const subQuestions = [...new Map(proposed.map((item) => [item.text.trim(), { text: item.text.trim(), aim: aimFromCues(item.text, item.aim) }] as const)).values()].filter(({ text }) => text);
    const frames: StudyFrame[] = [];
    for (const { text: subQuestion, aim } of subQuestions) {
      const extraction = await call<FrameExtraction>({
        stage: "study_frame_extraction", prompt: !HAN.test(subQuestion) && this.dependencies.prompts.extraction_en ? this.dependencies.prompts.extraction_en : this.dependencies.prompts.extraction, schema: EXTRACTION_SCHEMA,
        input: { original_question: original, sub_question: subQuestion, aim }, max_output_tokens: maxTokens,
        sanitize: sanitizeFrameExtraction, validate_business: (value: FrameExtraction) => frameExtractionProblems(value, aim, subQuestion),
      });
      frames.push(...buildFrames({ question: original, sub_question: subQuestion, extraction, first_id: frames.length + 1, aim }));
    }
    const finalFrames = dropDuplicateFrames(withOverallDoseResponse(mergeHorizonFrames(frames)));
    if (this.dependencies.normalizer) { await this.normalize(finalFrames); asTreatmentQuestions(finalFrames); }
    const answered = this.dependencies.named_concepts ? dropDuplicateFrames(recurrenceOfPopulationDisease(finalFrames, this.dependencies.named_concepts)) : finalFrames;
    return { frame_set: { schema_version: "1.0.0", original_question: original, frames: answered }, audits };
  }

  /** Annotates each distinct slot phrase once; a failed normalization leaves the slot un-normalized. */
  private async normalize(frames: StudyFrame[]): Promise<void> {
    const cache = new Map<string, Promise<FrameSlot["normalized"] | undefined>>();
    const annotate = async (slot: FrameSlot | undefined, role: string): Promise<void> => {
      if (!slot) return;
      const key = `${role}:${slot.text}`;
      if (!cache.has(key)) cache.set(key, this.dependencies.normalizer!.normalize({ text: slot.text, role }).catch(() => undefined));
      const normalized = await cache.get(key);
      if (normalized) slot.normalized = normalized;
    };
    for (const frame of frames) {
      await annotate(frame.population, "population");
      if (frame.population && !populationConjunction(frame.population.qualified_text ?? frame.population.text)) { const parts = this.dependencies.population_parts?.(frame.population.qualified_text ?? frame.population.text); if (parts) frame.population.parts = parts; }
      // "How do senna, docusate and lactulose compare": the named drugs are the levels of the comparison, whatever class word the model put in the exposure.
      if (frame.exposure && !frame.exposure.categories?.length && !frame.comparator?.levels?.length && /\b(?:compare|compared|comparison|versus|vs\.?|differ|different|between)\b|比较|对比|相比|差异/iu.test(frame.sub_question)) {
        const names = this.dependencies.drug_names?.(frame.sub_question);
        if (names && !names.some((name) => name.toLowerCase() === frame.exposure!.text.trim().toLowerCase())) {
          frame.exposure.categories = names;
          frame.assumptions.push(`The question names ${names.join(", ")}; they are the drugs compared, in place of “${frame.exposure.text}”. （问题点名了${names.join("、")}，按这几种药比较，而不是“${frame.exposure.text}”。）`);
        }
      }
      await annotate(frame.exposure, "exposure");
      if (frame.comparator?.levels?.length) {
        const compared: NonNullable<NonNullable<StudyFrame["comparator"]>["levels_normalized"]> = [];
        for (const text of frame.comparator.levels) {
          const level: FrameSlot = { text, verbatim: true };
          await annotate(level, "exposure");
          if (level.normalized) compared.push({ text, ...level.normalized });
        }
        if (compared.length) frame.comparator.levels_normalized = compared;
      }
      // A single exposure that names a defined formula is analysed as a one-level formula, like a ratio written in the question.
      if (frame.exposure && !frame.exposure.categories?.length && this.dependencies.formulas?.find(frame.exposure.text)) frame.exposure.categories = [frame.exposure.text];
      if (frame.exposure?.categories?.length) {
        const levels: NonNullable<FrameSlot["categories_normalized"]> = [];
        for (const text of frame.exposure.categories) {
          const formula = this.dependencies.formulas?.find(text);
          if (formula) { levels.push({ text, label_en: formula.label_en, category: "laboratory", formula: { expression: formula.expression, parts: formula.parts, ...(formula.unit ? { unit: formula.unit } : {}) } }); continue; }
          // A ratio level is two measurements: each part is normalized on its own so each maps to its MIMIC variable.
          const parts = ratioParts(text);
          if (parts) {
            const numerator: FrameSlot = { text: parts.numerator, verbatim: frame.exposure.verbatim }; const denominator: FrameSlot = { text: parts.denominator, verbatim: frame.exposure.verbatim };
            await annotate(numerator, "exposure"); await annotate(denominator, "covariate");
            if (numerator.normalized && denominator.normalized) levels.push({ text, label_en: `${numerator.normalized.label_en}/${denominator.normalized.label_en} ratio`, category: numerator.normalized.category, ratio: { numerator_en: numerator.normalized.label_en, denominator_en: denominator.normalized.label_en } });
            continue;
          }
          const level: FrameSlot = { text, verbatim: frame.exposure.verbatim };
          await annotate(level, "exposure");
          if (level.normalized) levels.push({ text, ...level.normalized });
        }
        if (levels.length) frame.exposure.categories_normalized = levels;
      }
      await annotate(frame.outcome, "outcome");
      if (frame.outcome?.components?.length) {
        const parts: NonNullable<FrameSlot["components_normalized"]> = [];
        for (const text of frame.outcome.components) {
          const part: FrameSlot = { text, verbatim: frame.outcome.verbatim };
          await annotate(part, "outcome");
          if (part.normalized) parts.push({ text, ...part.normalized });
        }
        if (parts.length) frame.outcome.components_normalized = parts;
      }
      for (const modifier of frame.modifiers) await annotate(modifier, "covariate");
      for (const mediator of frame.mediators) await annotate(mediator, "covariate");
      for (const predictor of frame.predictors) await annotate(predictor, "predictor");
      // A described characteristic is read like a baseline variable (drug classes by rule); a default one already carries its concept.
      for (const characteristic of frame.characteristics ?? []) if (!characteristic.normalized) await annotate(characteristic, "covariate");
      readTreatmentSubstance(frame, this.dependencies.treatment_substance);
      readClassDose(frame, this.dependencies.drug_class_size);
      readCombination(frame, this.dependencies.drug_label);
      readNamedDrugPair(frame, this.dependencies.drug_label);
      applyStatedGroups(frame);
      noteElderly(frame);
      measureStatedDefinition(frame, this.dependencies.measured_concept);
      applyMeasuredConditions(frame, this.dependencies.measured_concept);
      flagModelTranslatedDrugs(frame);
    }
  }
}

/**
 * Two drugs given together against one of them alone ("阿司匹林联合氯吡格雷与单用阿司匹林相比") differ only by the added drug, so the
 * question is that drug among patients on the other: among aspirin users, clopidogrel against none. Two combinations sharing a drug
 * ("万古霉素联合哌拉西林他唑巴坦与万古霉素联合头孢吡肟") compare the drugs that differ, among patients on the shared one. Searched as written,
 * a combination was one drug name nothing matched.
 */
const COMBINED = /^(.{2,40}?)\s*(?:联合|联用|合用|加用|并用|\+|＋|\bplus\b|\bcombined with\b|\bin combination with\b|\btogether with\b)\s*(.{2,40})$/iu;
const ALONE = /^(?:单用|单独使用|单独用|只用|仅用|单药)\s*(.{2,40})$|^(.{2,40}?)\s*(?:单药治疗|单药|单用|alone|only|monotherapy)$/iu;
export const readCombination = (frame: StudyFrame, label: ((text: string) => string | undefined) | undefined): void => {
  const exposure = frame.exposure;
  if (!label || !exposure) return;
  const strip = (text: string): string => text.replace(/^(?:使用|应用|接受|use of|using)\s*/iu, "").trim();
  const combined = strip(exposure.qualified_text ?? exposure.text).match(COMBINED) ?? strip(exposure.text).match(COMBINED);
  if (!combined) return;
  const [first, second] = [combined[1]!.trim(), combined[2]!.trim()];
  const firstLabel = label(first); const secondLabel = label(second);
  if (!firstLabel || !secondLabel || firstLabel === secondLabel) return;
  const comparatorText = strip(frame.comparator?.text ?? frame.comparator?.levels?.[0] ?? "");
  const alone = comparatorText.match(ALONE); const aloneDrug = alone ? (alone[1] ?? alone[2])!.trim() : comparatorText;
  const otherCombination = comparatorText.match(COMBINED);
  let background: { text: string; label: string }; let added: { text: string; label: string }; let comparator: StudyFrame["comparator"];
  if (otherCombination) {
    const shared = [otherCombination[1]!.trim(), otherCombination[2]!.trim()].map((text) => ({ text, label: label(text) }));
    const common = [{ text: first, label: firstLabel }, { text: second, label: secondLabel }].find((side) => shared.some((other) => other.label === side.label));
    const otherDrug = shared.find((other) => other.label && other.label !== common?.label);
    if (!common || !otherDrug?.label) return;
    background = common; added = common.label === firstLabel ? { text: second, label: secondLabel } : { text: first, label: firstLabel };
    comparator = { kind: "active", text: otherDrug.text, levels: [otherDrug.text], levels_normalized: [{ text: otherDrug.text, label_en: otherDrug.label, category: "medication", source: "catalog" }] };
  } else if (comparatorText && label(aloneDrug) && [firstLabel, secondLabel].includes(label(aloneDrug)!)) {
    background = label(aloneDrug) === firstLabel ? { text: first, label: firstLabel } : { text: second, label: secondLabel };
    added = background.label === firstLabel ? { text: second, label: secondLabel } : { text: first, label: firstLabel };
    comparator = { kind: "absence" };
  } else return;
  frame.exposure = { text: added.text, verbatim: exposure.verbatim, qualified_text: exposure.qualified_text ?? exposure.text, normalized: { label_en: added.label, category: "medication", source: "catalog" } };
  frame.comparator = comparator;
  const population = frame.population;
  const parts = [population?.normalized?.label_en ?? population?.text, background.label].filter((part): part is string => Boolean(part));
  frame.population = { ...(population ?? { text: background.text, verbatim: false }), text: population ? `${population.text}（${background.text}）` : background.text, ...(population ? { qualified_text: population.qualified_text ?? population.text } : {}), parts };
  const versus = comparator?.kind === "active" ? `${added.label} vs ${comparator.levels_normalized![0]!.label_en}` : `${added.label} vs no ${added.label}`;
  frame.assumptions.push(`The combination is analysed as the drug that differs: among patients who received ${background.label} during the admission, ${versus}. （联合用药按不同的那种药物分析：在住院期间使用${background.text}的患者中，比较${comparator?.kind === "active" ? `${added.text}与${comparator.text}` : `使用与不使用${added.text}`}。）`);
};

/**
 * "使用阿托伐他汀与使用瑞舒伐他汀相比": two named drugs compared with each other, which the model may write as their class ("他汀类药物")
 * against none. When the question states two catalogued drugs on either side of a comparison and the aim has no active comparator, the
 * drugs are the exposure and the comparator.
 */
export const readNamedDrugPair = (frame: StudyFrame, label: ((text: string) => string | undefined) | undefined): void => {
  const exposure = frame.exposure;
  if (!label || !exposure || frame.comparator?.kind === "active" || exposure.categories?.length) return;
  const strip = (text: string): string => text.replace(/^.*(?:使用|应用|服用|接受|患者中?|人群中?)/u, "").replace(/(?:的)?(?:患者|人群|病人|者|治疗)$/u, "").trim();
  // "A与B相比", or "使用A与使用B的Y患者" (two treated groups named before who they are).
  const match = frame.sub_question.match(/(?:使用|应用|服用|接受)?([^，。；、,;与和]{2,30}?)(?:与|和|跟|同)(?:使用|应用|服用|接受)?([^，。；、,;的]{2,30}?)(?:相比|比较|对比|的)/u)
    ?? frame.sub_question.match(/\b([a-z][a-z0-9 -]{2,40}?)\s+(?:versus|vs\.?|compared (?:with|to))\s+([a-z][a-z0-9 -]{2,40}?)(?=[,.;?)]|\s+(?:in|on|for|among|and|is|are|was|were|associated|with)\b|$)/iu);
  if (!match) return;
  const [first, second] = [strip(match[1]!), strip(match[2]!)];
  const firstLabel = label(first); const secondLabel = label(second);
  if (!firstLabel || !secondLabel || firstLabel === secondLabel) return;
  if (exposure.normalized?.label_en && [firstLabel, secondLabel].includes(exposure.normalized.label_en)) return;
  frame.exposure = { text: first, verbatim: true, normalized: { label_en: firstLabel, category: "medication", source: "catalog" } };
  frame.comparator = { kind: "active", text: second, levels: [second], levels_normalized: [{ text: second, label_en: secondLabel, category: "medication", source: "catalog" }] };
  if (frame.facets.goal !== "evaluate_treatment") { frame.facets = { ...frame.facets, goal: "evaluate_treatment" }; frame.study_type = deriveStudyType(frame.facets); }
  frame.assumptions.push(`The question compares ${firstLabel} with ${secondLabel}, not “${exposure.text}” with none. （问题比较的是${first}与${second}，而不是“${exposure.text}”与不使用。）`);
};

/**
 * The dose of a drug class ("每日镇静药物剂量": propofol, midazolam, dexmedetomidine…) adds amounts of different drugs, whose doses
 * cannot be added, so no dose-response can be read from it. The class is analysed as any use, and the plan says how to ask for a dose.
 */
export const readClassDose = (frame: StudyFrame, size: ((text: string) => number | undefined) | undefined): void => {
  const exposure = frame.exposure;
  // A dose named in the words ("每日…剂量") is a dose question whatever the model marked (the compiler sums it the same way).
  const dose = frame.facets.dose_question || /剂量|用量|\bdose\b|\bdosage\b/iu.test(`${exposure?.text ?? ""} ${exposure?.qualified_text ?? ""}`);
  if (!size || !dose || !exposure || exposure.normalized?.category !== "medication") return;
  const members = size(exposure.text) ?? size(exposure.normalized.label_en);
  if (!members || members < 2) return;
  frame.facets = { ...frame.facets, dose_question: false };
  frame.study_type = deriveStudyType(frame.facets);
  // The compiler reads dose words in the exposure as a summed dose, so the words go; the class is what is analysed.
  frame.exposure = { ...exposure, text: exposure.normalized.label_en, qualified_text: exposure.qualified_text ?? exposure.text };
  frame.assumptions.push(`“${exposure.text}” is a class of ${members} drugs whose doses cannot be added, so it is analysed as any use, not as a dose. Ask about one drug (for example its daily dose of propofol) for a dose-response analysis. （“${exposure.text}”是 ${members} 种药物的类别，剂量不能相加，故按是否使用分析；如需剂量-反应，请指定一种药物。）`);
};

/**
 * A substance that is both a laboratory value and a drug (albumin) is the drug when the question evaluates giving it ("使用白蛋白与不使用相比",
 * "use of albumin vs none"): nobody "uses" a blood level. The model reads the name alone and often calls it a laboratory value, which
 * silently analysed the albumin level instead of albumin given. In any other design the name stays the measurement.
 */
export const readTreatmentSubstance = (frame: StudyFrame, lookup: ((text: string) => string | undefined) | undefined): void => {
  const exposure = frame.exposure;
  if (!lookup || !exposure || frame.facets.goal !== "evaluate_treatment" || exposure.categories?.length) return;
  if (exposure.normalized?.category === "medication") return;
  const drug = lookup(exposure.text) ?? (exposure.normalized ? lookup(exposure.normalized.label_en) : undefined);
  if (!drug) return;
  exposure.normalized = { label_en: drug, category: "medication", source: "catalog" };
  frame.assumptions.push(`“${exposure.text}” is compared as a treatment given (${drug}), not as its laboratory level, because the question evaluates using it. （问题评价的是使用“${exposure.text}”，因此按给药分析，而不是其化验水平。）`);
};

/**
 * "低钠血症（血钠<130 mmol/L）": the researcher defines the condition by a cut-off on a measure. When the measure is one MIMIC records
 * (blood sodium), that definition is analysed as written, the measured value against the cut-off, instead of the coded diagnosis, which
 * is under-recorded. A measure the pack does not record (BMI here) keeps the coded condition the framing chose.
 */
export const measureStatedDefinition = (frame: StudyFrame, lookup: ((text: string) => string | undefined) | undefined): void => {
  const exposure = frame.exposure;
  const written = exposure?.qualified_text;
  if (!lookup || !exposure || !written || exposure.threshold || exposure.categories?.length) return;
  const definition = written.match(/^(.{2,30}?)\s*[（(]([^（）()]+)[）)]\s*$/u);
  const inner = definition ? parseThreshold(definition[2]!) : undefined;
  const measure = inner ? lookup(inner.core.trim()) : undefined;
  if (!inner || !measure) return;
  const coded = `In “${written}” the cut-off in brackets defines`;
  frame.assumptions = frame.assumptions.filter((assumption) => !assumption.startsWith(coded));
  frame.exposure = { ...exposure, text: inner.core.trim(), threshold: { operator: inner.operator, value: inner.value, ...(inner.unit ? { unit: inner.unit } : {}) }, normalized: { label_en: measure, category: "laboratory", source: "catalog" } };
  frame.assumptions.push(`“${written}” is analysed by its stated definition: ${measure} ${({ gt: ">", gte: "≥", lt: "<", lte: "≤" })[inner.operator]} ${inner.value}${inner.unit ? ` ${inner.unit}` : ""} as measured, not the coded diagnosis. （“${written}”按所给定义分析：实测${inner.core.trim()}${({ gt: ">", gte: "≥", lt: "<", lte: "≤" })[inner.operator]}${inner.value}${inner.unit ? ` ${inner.unit}` : ""}，而不是诊断编码。）`);
};

/**
 * Groups the researcher states by cut-offs ("按入院血钾水平分组（<3.5、3.5–5.0、>5.0 mmol/L）", "年龄（≥65岁 vs <65岁）") are the groups the
 * analysis compares: each item becomes an interval (study-spec contrast `stated_groups`), and a value belongs to the first group whose
 * bounds hold it. Before this, the stated groups were silently replaced by quartiles.
 */
const NUMBER = String.raw`\d+(?:\.\d+)?`;
const UNIT = String.raw`(?:[×xX*]?\s*10\s*\^?\s*[0-9⁹³]+\s*/\s*[a-zA-Zμµ]+|[a-zA-Zμµ%/·.°℃]+[a-zA-Zμµ%/·.\d^]*|岁|小时|天)?`;
const BOUND = new RegExp(`^\\s*(<=|>=|≤|≥|<|>|＜|＞|≦|≧)\\s*(${NUMBER})\\s*(${UNIT})\\s*$`, "u");
const RANGE = new RegExp(`^\\s*(${NUMBER})\\s*(${UNIT})\\s*(?:-|–|—|~|～|至|到)\\s*(${NUMBER})\\s*(${UNIT})\\s*$`, "u");
const GROUP_SEPARATOR = /[、,，;；]|\s+(?:vs\.?|versus|or)\s+|\s*(?:与|和|对比|比较|vs\.?)\s*/iu;
type StatedGroupItem = NonNullable<FrameSlot["groups"]>[number];
const groupOf = (item: string): { group: StatedGroupItem; unit?: string } | undefined => {
  const bound = item.match(BOUND);
  if (bound) {
    const operator = bound[1]!.replace("＜", "<").replace("＞", ">").replace("≦", "≤").replace("≧", "≥");
    const value = Number(bound[2]); const unit = bound[3]?.trim() || undefined;
    const lower = operator === ">" || operator === ">=" || operator === "≥";
    const inclusive = operator.includes("=") || operator === "≤" || operator === "≥";
    const symbol = lower ? (inclusive ? ">=" : ">") : (inclusive ? "<=" : "<");
    return { group: { label: `${symbol}${value}`, ...(lower ? { lower: value, lower_inclusive: inclusive } : { upper: value, upper_inclusive: inclusive }) }, ...(unit ? { unit } : {}) };
  }
  const range = item.match(RANGE);
  if (range) {
    const low = Number(range[1]); const high = Number(range[3]); const unit = (range[4]?.trim() || range[2]?.trim()) || undefined;
    if (!(low < high)) return undefined;
    return { group: { label: `${low}-${high}`, lower: low, lower_inclusive: true, upper: high, upper_inclusive: true }, ...(unit ? { unit } : {}) };
  }
  return undefined;
};
/** The groups a bracket of the text states, with the unit written on any of them; undefined unless every item is a group. */
export const parseStatedGroups = (text: string): { groups: StatedGroupItem[]; unit?: string; written: string } | undefined => {
  // In brackets ("（<3.5、3.5–5.0、>5.0 mmol/L）"), or written before "分组/分为/groups" without brackets ("按<4、4–12、>12 ×10^9/L分组").
  const unbracketed = [...text.matchAll(/(?:按|分为|分成|by|into)?\s*([<>≤≥＜＞]=?\s*\d[^，。；;？?（()）]*?)\s*(?:分组|分为|分成|分层|组|groups?)/giu)].map((match) => match[1]!);
  for (const inner of [...[...text.matchAll(/[（(]([^（）()]+)[）)]/gu)].map((match) => match[1]!), ...unbracketed]) {
    const match = [inner, inner] as const;
    const items = match[1].split(GROUP_SEPARATOR).map((item) => item.trim()).filter(Boolean);
    if (items.length < 2) continue;
    const read = items.map(groupOf);
    if (read.some((item) => !item)) continue;
    const unit = read.map((item) => item!.unit).find((value) => value && !/^(?:岁|小时|天)$/u.test(value));
    return { groups: read.map((item) => item!.group), ...(unit ? { unit } : {}), written: match[1].trim() };
  }
  return undefined;
};
/** Two groups on either side of one cut-off ("≥300与<300", "> 2 vs ≤ 2"): the first side is the exposed group. */
export const complementarySplit = (text: string): { threshold: { operator: "gt" | "gte" | "lt" | "lte"; value: number; unit?: string }; written: string } | undefined => {
  const side = String.raw`(<=|>=|≤|≥|<|>|＜|＞)\s*(${NUMBER})\s*(${UNIT})`;
  const match = text.match(new RegExp(`${side}\\s*(?:与|和|对比|比较|vs\\.?|versus|or|and)\\s*${side}`, "iu"));
  if (!match) return undefined;
  const first = groupOf(`${match[1]}${match[2]}`)!.group; const second = groupOf(`${match[4]}${match[5]}`)!.group;
  const cut = first.lower ?? first.upper; const other = second.lower ?? second.upper;
  if (cut === undefined || cut !== other || (first.lower === undefined) === (second.lower === undefined)) return undefined;
  // Complementary: one side includes the cut-off and the other excludes it (≥300 vs <300), or neither claims it twice.
  const operator: "gt" | "gte" | "lt" | "lte" = first.lower !== undefined ? (first.lower_inclusive ? "gte" : "gt") : (first.upper_inclusive ? "lte" : "lt");
  const unit = (match[3]?.trim() || match[6]?.trim()) || undefined;
  return { threshold: { operator, value: cut, ...(unit && !/^(?:岁|小时|天)$/u.test(unit) ? { unit } : {}) }, written: match[0].trim() };
};

/** The written items of a stated grouping, kept for the plan's wording. */
export const statedGroups = (text: string): string[] | undefined => {
  const parsed = parseStatedGroups(text);
  return parsed ? parsed.written.split(GROUP_SEPARATOR).map((item) => item.trim()).filter(Boolean) : undefined;
};
/**
 * A modifier written as its two levels ("diabetic and non-diabetic", "with and without diabetes", "糖尿病与非糖尿病", "有无糖尿病") is the
 * variable itself; searched as written, "non" was read as part of a diagnosis name.
 */
export const modifierByLevels = (text: string): string | undefined => {
  const trimmed = text.trim();
  return trimmed.match(/^(.+?)\s+(?:and|or|vs\.?|versus)\s+non-?\s*\1(?:\s+(?:patients?|people|subjects))?$/iu)?.[1]
    ?? trimmed.match(/^(?:with|having)\s+(?:and|or)\s+without\s+(.+)$/iu)?.[1]
    ?? trimmed.match(/^(?:有无|是否有|是否合并|合并与不合并|伴或不伴|伴与不伴)(.{2,20})$/u)?.[1]
    ?? trimmed.match(/^(.{2,20}?)(?:与|和|或|vs\.?|对比)非\1(?:患者|人群)?$/u)?.[1];
};
/** An age split written in words ("older and younger than 75", "75岁以上与以下", "aged 75 or older vs younger"): the groups ≥N and <N. */
export const ageSplit = (text: string): number | undefined => {
  const value = text.match(/(?:older|younger)\s+(?:and|or|vs\.?|versus)\s+(?:younger|older)\s+than\s+(\d{2,3})/iu)?.[1]
    ?? text.match(/(?:above|over)\s+(?:and|or|vs\.?)\s+(?:below|under)\s+(\d{2,3})/iu)?.[1]
    ?? text.match(/(\d{2,3})\s*(?:years?|岁)\s*(?:or older|and older|以上|及以上)\s*(?:与|和|vs\.?|versus|or|and)\s*(?:younger|以下|以下者|under|below)/iu)?.[1]
    ?? text.match(/(?:aged?\s*)?[<＜]\s*(\d{2,3})\s*(?:岁|years?)?\s*(?:与|和|vs\.?|versus|or|and)\s*[≥>]=?\s*\1/iu)?.[1];
  const age = value ? Number(value) : undefined;
  return age !== undefined && age >= 18 && age <= 110 ? age : undefined;
};
export const applyStatedGroups = (frame: StudyFrame): void => {
  // "乳酸≥4与<4 mmol/L相比": a comparator that is only the other side of a cut-off ("<4 mmol/L") is not a group to search for (it was
  // searched and matched hypoglycaemia); the comparison is the exposure against its own cut-off.
  const comparatorText = frame.comparator?.text ?? frame.comparator?.levels?.[0];
  if (frame.exposure && frame.comparator?.kind === "active" && comparatorText && BOUND.test(comparatorText)) {
    const split = complementarySplit(frame.sub_question);
    if (split) {
      const exposure = frame.exposure;
      frame.comparator = { kind: "absence" };
      frame.exposure = { ...exposure, text: exposure.text.replace(/\s*(?:<=|>=|≤|≥|<|>|＜|＞)\s*\d+(?:\.\d+)?\s*\S*$/u, "").trim() || exposure.text, threshold: split.threshold, ...(exposure.normalized ? { normalized: { ...exposure.normalized, category: exposure.normalized.category === "medication" ? exposure.normalized.category : "laboratory" } } : {}) };
      if (frame.facets.goal === "evaluate_treatment") { frame.facets = { ...frame.facets, goal: "relate_factor" }; frame.study_type = deriveStudyType(frame.facets); }
      frame.assumptions.push(`“${split.written}” compares the two sides of one cut-off, so “${comparatorText}” is not a separate group. （“${split.written}”比较同一切点的两侧，“${comparatorText}”不是另一个组。）`);
    }
  }
  // An age modifier split in words, which the bracket rule below does not see.
  const ageAt = ageSplit(frame.sub_question);
  if (ageAt !== undefined) frame.modifiers = frame.modifiers.map((modifier) => {
    if (modifier.groups?.length || !/\bage\b|年龄|older|younger|elderly/iu.test(`${modifier.text} ${modifier.normalized?.label_en ?? ""}`)) return modifier;
    frame.assumptions.push(`The modifier age is compared in the two groups stated: ≥${ageAt} and <${ageAt} years. （年龄按所给的 ≥${ageAt} 岁与 <${ageAt} 岁两组比较。）`);
    return { ...modifier, text: /\p{Script=Han}/u.test(modifier.text) ? "年龄" : "Age", groups: [{ label: `>=${ageAt}`, lower: ageAt, lower_inclusive: true }, { label: `<${ageAt}`, upper: ageAt, upper_inclusive: false }] };
  });
  frame.modifiers = frame.modifiers.map((modifier) => {
    const variable = modifierByLevels(modifier.qualified_text ?? modifier.text) ?? modifierByLevels(modifier.text);
    if (!variable) return modifier;
    frame.assumptions.push(`The modifier “${modifier.text}” names the two levels of “${variable}”, which is the variable compared. （效应修饰因素“${modifier.text}”是“${variable}”的两个水平，按“${variable}”比较。）`);
    // The model's label for the levels ("Diabetes status") names no variable either: "status" goes.
    const label = modifier.normalized?.label_en.replace(/\s+(?:status|history|group|groups)$/iu, "").trim();
    return { ...modifier, text: variable.trim(), qualified_text: variable.trim(), ...(modifier.normalized && label ? { normalized: { ...modifier.normalized, label_en: label } } : {}) };
  });
  // A modifier written with its split ("年龄（≥65岁 vs <65岁）") is the variable itself, compared in the stated groups.
  frame.modifiers = frame.modifiers.map((modifier) => {
    const written = modifier.text.match(/^(.{1,30}?)\s*[（(]([^（）()]*\d[^（）()]*)[）)]\s*$/u);
    if (!written) return modifier;
    const name = written[1]!.trim(); const parsed = parseStatedGroups(modifier.text);
    const normalized = modifier.normalized ? { normalized: { ...modifier.normalized, label_en: modifier.normalized.label_en.replace(/\s*[（(][^（）()]*[）)]\s*$/u, "").trim() || modifier.normalized.label_en } } : {};
    if (!parsed) {
      if (!/vs\.?|versus|对比|比较|[<>≤≥＜＞]|[、,，]/iu.test(written[2]!)) return modifier;
      frame.assumptions.push(`The split stated for the modifier “${name}” (${written[2]!.trim()}) could not be read as groups: “${name}” is grouped as the method groups it (the groups are shown with the result). （效应修饰因素“${name}”所给的分组（${written[2]!.trim()}）无法识别：按方法的默认分组分析，分组随结果列出。）`);
      return { ...modifier, text: name, qualified_text: modifier.text, ...normalized };
    }
    frame.assumptions.push(`The modifier “${name}” is compared in the groups stated: ${parsed.groups.map(({ label }) => label).join(", ")}${parsed.unit ? ` ${parsed.unit}` : ""}. （效应修饰因素“${name}”按所给分组比较：${parsed.written}。）`);
    return { ...modifier, text: name, qualified_text: modifier.text, groups: parsed.groups, ...(parsed.unit ? { groups_unit: parsed.unit } : {}), ...normalized };
  });
  const exposure = frame.exposure;
  // One computed level (a formula or ratio the normalizer recognised) is still one measured variable.
  const singleComputed = exposure?.categories?.length === 1 && (exposure.categories_normalized ?? []).some(({ formula, ratio }) => formula || ratio);
  if (!exposure || (exposure.categories?.length && !singleComputed)) return;
  if (exposure.threshold && !singleComputed) return;
  // "嗜酸性粒细胞计数≥300与<300相比", "≥ 2 vs < 2": two complementary groups at one cut-off are that cut-off.
  const split = complementarySplit(exposure.qualified_text ?? "") ?? complementarySplit(frame.sub_question);
  // A cut-off on a variable computed from others (eosinophil count = WBC × eosinophil %, NLR, GCS) can only be applied once the value is
  // computed: as two groups, which the analysis forms after the formula. As a threshold it was applied to the formula's first part.
  const computed = (exposure.categories_normalized ?? []).some(({ formula, ratio }) => formula || ratio);
  const cut = split?.threshold ?? exposure.threshold;
  if (computed && cut) {
    const at = cut.value; const unit = cut.unit;
    const upper = cut.operator === "gt" || cut.operator === "gte";
    const inclusive = cut.operator === "gte" || cut.operator === "lte";
    const symbol = { gt: ">", gte: ">=", lt: "<", lte: "<=" }[cut.operator]; const other = { gt: "<=", gte: "<", lt: ">=", lte: ">" }[cut.operator];
    const meets: StatedGroupItem = upper ? { label: `${symbol}${at}`, lower: at, lower_inclusive: inclusive } : { label: `${symbol}${at}`, upper: at, upper_inclusive: inclusive };
    const rest: StatedGroupItem = upper ? { label: `${other}${at}`, upper: at, upper_inclusive: !inclusive } : { label: `${other}${at}`, lower: at, lower_inclusive: !inclusive };
    const { threshold: _threshold, ...withoutThreshold } = exposure;
    frame.exposure = { ...withoutThreshold, groups: [meets, rest], ...(unit ? { groups_unit: unit } : {}) };
    if (frame.study_type === "association") { frame.study_type = "group_comparison"; frame.facets = { ...frame.facets, goal: "compare_groups" }; }
    frame.assumptions.push(`“${exposure.text}” is computed from other measurements, so the cut-off ${symbol}${at}${unit ? ` ${unit}` : ""} is applied to the computed value as two groups. （“${exposure.text}”由其他测量值计算得出，切点按计算后的数值分为两组使用。）`);
    return;
  }
  if (split) {
    frame.exposure = { ...exposure, threshold: split.threshold };
    frame.assumptions.push(`“${split.written}” compares the two sides of one cut-off: ${exposure.text} ${({ gt: ">", gte: "≥", lt: "<", lte: "≤" })[split.threshold.operator]} ${split.threshold.value}${split.threshold.unit ? ` ${split.threshold.unit}` : ""} against the rest. （“${split.written}”比较同一切点的两侧。）`);
    return;
  }
  const parsed = parseStatedGroups(exposure.qualified_text ?? "") ?? parseStatedGroups(exposure.text) ?? parseStatedGroups(frame.sub_question);
  if (!parsed) return;
  // An association asked "by groups" compares the groups; designs that model the exposure in other ways keep the measured value.
  if (frame.study_type === "association") { frame.study_type = "group_comparison"; frame.facets = { ...frame.facets, goal: "compare_groups" }; }
  if (frame.study_type !== "group_comparison" && frame.study_type !== "descriptive") {
    frame.assumptions.push(`The groups stated for “${exposure.text}” (${parsed.written}) are not applied in this design: the value is analysed as a measured value. （“${exposure.text}”所给的分组（${parsed.written}）在此设计中不适用：按测量值分析。）`);
    return;
  }
  frame.exposure = { ...exposure, text: exposure.text.replace(/\s*[（(][^（）()]*[）)]\s*$/u, "").trim() || exposure.text, groups: parsed.groups, ...(parsed.unit ? { groups_unit: parsed.unit } : {}) };
  frame.assumptions.push(`“${frame.exposure.text}” is compared in the groups stated: ${parsed.groups.map(({ label }) => label).join(", ")}${parsed.unit ? ` ${parsed.unit}` : ""}; a value belongs to the first group whose bounds hold it. （“${frame.exposure.text}”按所给分组比较：${parsed.written}。）`);
};

/** "老年", "elderly" with no age stated is read as 65 years or older (study-spec-compiler populationAge); the plan says so. */
export const noteElderly = (frame: StudyFrame): void => {
  const text = frame.population?.qualified_text ?? frame.population?.text ?? "";
  if (!ELDERLY.test(text) || /\d{1,3}\s*(?:岁|years?)|(?:aged?|年龄)\s*[≥>≤<]/iu.test(text)) return;
  const word = text.match(ELDERLY)![0];
  frame.assumptions.push(`“${word}” names no age, so it is read as 65 years or older. （“${word}”未给出年龄，按 65 岁及以上分析。）`);
};

/**
 * A drug the catalog does not know is translated by the small model, which has turned drug names into unrelated drugs
 * (olmesartan into omeprazole). The translation is therefore an open question (question-plan openQuestions): the plan waits for
 * the researcher to confirm it instead of running unattended.
 */
export const flagModelTranslatedDrugs = (frame: StudyFrame): void => {
  // An umbrella phrase whose listed members are all known ("不同类型降压药（β受体阻滞剂、CCB…）") is analysed as those members, so only
  // the members' names matter.
  const members = frame.exposure?.categories_normalized ?? [];
  const umbrella = members.length > 0 && members.every(({ category, source }) => category !== "medication" || source !== "model");
  const named: Array<{ text: string; normalized?: { label_en: string; category: string; source?: string } | undefined }> = [
    ...(frame.exposure && !umbrella ? [{ text: frame.exposure.text, normalized: frame.exposure.normalized }] : []),
    ...(frame.exposure?.categories_normalized ?? []).map(({ text, ...rest }) => ({ text, normalized: rest })),
    ...(frame.comparator?.levels_normalized ?? []).map(({ text, ...rest }) => ({ text, normalized: rest })),
    ...frame.predictors.map((slot) => ({ text: slot.text, normalized: slot.normalized })),
    ...(frame.characteristics ?? []).map((slot) => ({ text: slot.text, normalized: slot.normalized })),
  ];
  const seen = new Set<string>();
  for (const { text, normalized } of named) {
    if (normalized?.category !== "medication" || normalized.source !== "model" || seen.has(text)) continue;
    // A name the researcher wrote in English that the model only re-cased or re-spaced ("cisatracurium" → "Cisatracurium") was not
    // translated: there is nothing to confirm.
    const spelled = (value: string): string => value.normalize("NFKC").toLocaleLowerCase("en-US").replaceAll(/[\s\-_]+/gu, "");
    if (spelled(text) === spelled(normalized.label_en)) continue;
    seen.add(text);
    frame.assumptions.push(`“${text}” is not in the drug catalog; the model translated it as “${normalized.label_en}”. Check that this is the drug you mean before confirming.`);
  }
};

/**
 * An outcome that is one of the population's own conditions ("心肌梗死" among "肥胖合并心梗" patients) is present in every patient of
 * that admission, so it compares nothing. What such a question can ask is whether the disease comes back: the outcome becomes a
 * readmission with that diagnosis (study-spec-compiler readmissionOutcome), the reading recurrenceOf gives "X再发生". Concepts are
 * compared, not words ("心梗" and "心肌梗死" name the same concept). An aim that then repeats another is removed by dropDuplicateFrames.
 */
export const recurrenceOfPopulationDisease = (frames: StudyFrame[], named: (text: string) => string[] | undefined): StudyFrame[] => {
  for (const frame of frames) {
    const outcome = frame.outcome;
    // Only an outcome that is the disease itself: a phrase that also names what happens to it (预后, 死亡, 风险, 事件, readmission…)
    // asks something else and is left as it is.
    if (!outcome || !frame.population || outcome.components?.length || /入院|住院|预后|结局|死亡|风险|事件|发生率|评分|readmi|admission|prognosis|outcome|death|mortality|risk|event|score/iu.test(`${outcome.text} ${outcome.normalized?.label_en ?? ""}`)) continue;
    const own = named(outcome.text);
    const population = [...(named(frame.population.text) ?? []), ...(frame.population.qualified_text ? named(frame.population.qualified_text) ?? [] : [])];
    if (own?.length !== 1 || !population.includes(own[0]!)) continue;
    const text = outcome.text;
    // The same recurrence asked in other words ("心梗再发生" next to "心肌梗死") is written as that aim is, so the two are one analysis.
    const asked = frames.map((other) => other.outcome?.text.match(/^因(.+?)再入院$|^readmission for (.+)$/iu)).map((match) => match?.[1] ?? match?.[2]).find((disease) => disease && named(disease)?.includes(own[0]!));
    const english = !/\p{Script=Han}/u.test(text);
    frame.outcome = { ...outcome, text: english ? `readmission for ${asked ?? text}` : `因${asked ?? text}再入院`, normalized: { label_en: `Readmission for ${own[0]}`, category: "outcome" } };
    frame.assumptions.push(`“${text}” is a condition of every patient in the population, so it is analysed as its recurrence: a later admission with the diagnosis within 365 days of discharge. （“${text}”是人群中每位患者都有的疾病，因此按复发分析：出院后 365 天内因该诊断再入院。）`);
  }
  return frames;
};
