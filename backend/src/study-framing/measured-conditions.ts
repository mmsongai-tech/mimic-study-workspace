import type { FrameSlot, StudyFrame } from "./domain/study-frame.js";

/**
 * Conditions that are defined by a laboratory value or a vital sign ("低钠血症", "lactic acidosis", "thrombocytopenia"). Diagnosis codes
 * record few of them (a low sodium is rarely coded), so without a stated cut-off the condition is read as its measurement against the
 * conventional cut-off below, and the plan says so; a cut-off the researcher states wins (measureStatedDefinition). The measure is
 * named as the platform's measured concepts name it, so the usual lookup and unit rules apply. Version this list with its users.
 */
export const MEASURED_CONDITIONS_VERSION = "2026-12-04.1";

interface MeasuredCondition {
  pattern: RegExp;
  measure: { en: string; zh: string };
  operator: "gt" | "gte" | "lt" | "lte";
  value: number;
  unit: string;
  name: { en: string; zh: string };
}

const CONDITIONS: MeasuredCondition[] = [
  { pattern: /^(?:lactic acidosis|乳酸酸中毒)$/iu, measure: { en: "Lactate", zh: "乳酸" }, operator: "gte", value: 4, unit: "mmol/L", name: { en: "lactic acidosis", zh: "乳酸酸中毒" } },
  { pattern: /^(?:hyperlactat(?:a)?emia|高乳酸血症)$/iu, measure: { en: "Lactate", zh: "乳酸" }, operator: "gt", value: 2, unit: "mmol/L", name: { en: "hyperlactatemia", zh: "高乳酸血症" } },
  { pattern: /^(?:hyponat(?:r)?(?:a)?emia|低钠血症|低钠)$/iu, measure: { en: "Sodium", zh: "血钠" }, operator: "lt", value: 135, unit: "mEq/L", name: { en: "hyponatremia", zh: "低钠血症" } },
  { pattern: /^(?:hypernat(?:r)?(?:a)?emia|高钠血症|高钠)$/iu, measure: { en: "Sodium", zh: "血钠" }, operator: "gt", value: 145, unit: "mEq/L", name: { en: "hypernatremia", zh: "高钠血症" } },
  { pattern: /^(?:hypokal(?:a)?emia|低钾血症|低钾)$/iu, measure: { en: "Potassium", zh: "血钾" }, operator: "lt", value: 3.5, unit: "mEq/L", name: { en: "hypokalemia", zh: "低钾血症" } },
  { pattern: /^(?:hyperkal(?:a)?emia|高钾血症|高钾)$/iu, measure: { en: "Potassium", zh: "血钾" }, operator: "gt", value: 5, unit: "mEq/L", name: { en: "hyperkalemia", zh: "高钾血症" } },
  { pattern: /^(?:hypomagnes(?:a)?emia|低镁血症|低镁)$/iu, measure: { en: "Magnesium", zh: "血镁" }, operator: "lt", value: 1.7, unit: "mg/dL", name: { en: "hypomagnesemia", zh: "低镁血症" } },
  { pattern: /^(?:hypocalc(?:a)?emia|低钙血症|低钙)$/iu, measure: { en: "Total calcium", zh: "血钙" }, operator: "lt", value: 8.5, unit: "mg/dL", name: { en: "hypocalcemia", zh: "低钙血症" } },
  { pattern: /^(?:hypercalc(?:a)?emia|高钙血症)$/iu, measure: { en: "Total calcium", zh: "血钙" }, operator: "gt", value: 10.5, unit: "mg/dL", name: { en: "hypercalcemia", zh: "高钙血症" } },
  { pattern: /^(?:hypophosphat(?:a)?emia|低磷血症)$/iu, measure: { en: "Phosphate", zh: "血磷" }, operator: "lt", value: 2.5, unit: "mg/dL", name: { en: "hypophosphatemia", zh: "低磷血症" } },
  { pattern: /^(?:hypoglyc(?:a)?emia|低血糖)$/iu, measure: { en: "Glucose", zh: "血糖" }, operator: "lt", value: 70, unit: "mg/dL", name: { en: "hypoglycemia", zh: "低血糖" } },
  { pattern: /^(?:hyperglyc(?:a)?emia|高血糖)(?:\s*(?:on|at)\s+admission|\s*入院时?)?$/iu, measure: { en: "Glucose", zh: "血糖" }, operator: "gt", value: 180, unit: "mg/dL", name: { en: "hyperglycemia", zh: "高血糖" } },
  { pattern: /^(?:thrombocytopenia|血小板减少(?:症)?)$/iu, measure: { en: "Platelet count", zh: "血小板计数" }, operator: "lt", value: 150, unit: "K/uL", name: { en: "thrombocytopenia", zh: "血小板减少" } },
  { pattern: /^(?:hypoalbumin(?:a)?emia|低白蛋白血症|低蛋白血症)$/iu, measure: { en: "Albumin", zh: "白蛋白" }, operator: "lt", value: 3.5, unit: "g/dL", name: { en: "hypoalbuminemia", zh: "低白蛋白血症" } },
  { pattern: /^(?:leukocytosis|白细胞增多(?:症)?)$/iu, measure: { en: "White blood cell count", zh: "白细胞计数" }, operator: "gt", value: 12, unit: "K/uL", name: { en: "leukocytosis", zh: "白细胞增多" } },
  { pattern: /^(?:leukopenia|白细胞减少(?:症)?)$/iu, measure: { en: "White blood cell count", zh: "白细胞计数" }, operator: "lt", value: 4, unit: "K/uL", name: { en: "leukopenia", zh: "白细胞减少" } },
  { pattern: /^(?:fever|pyrexia|发热|发烧)$/iu, measure: { en: "Temperature", zh: "体温" }, operator: "gte", value: 38, unit: "°C", name: { en: "fever", zh: "发热" } },
];

const SYMBOL = { gt: ">", gte: "≥", lt: "<", lte: "≤" } as const;

/** The measured definition a condition name has, or undefined. `lookup` must find the measure among the platform's measured concepts. */
export const measuredCondition = (text: string, lookup: (name: string) => string | undefined): { measure: string; written_measure: string; operator: MeasuredCondition["operator"]; value: number; unit: string; condition: MeasuredCondition["name"] } | undefined => {
  const core = text.normalize("NFKC").trim().replace(/(?:的)?(?:发生(?:率)?|incidence|occurrence|患者|patients?)$/iu, "").trim();
  const found = CONDITIONS.find(({ pattern }) => pattern.test(core));
  if (!found) return undefined;
  const measure = lookup(found.measure.zh) ?? lookup(found.measure.en);
  return measure ? { measure, written_measure: /\p{Script=Han}/u.test(text) ? found.measure.zh : found.measure.en, operator: found.operator, value: found.value, unit: found.unit, condition: found.name } : undefined;
};

/**
 * Applies the measured definition to the exposure and the outcome of an aim when they name such a condition without a cut-off. The
 * outcome is whether the worst value during follow-up crosses the cut-off; an exposure is whether the first-day value does.
 */
export const applyMeasuredConditions = (frame: StudyFrame, lookup: ((name: string) => string | undefined) | undefined): void => {
  if (!lookup) return;
  const apply = (slot: FrameSlot | undefined, role: "exposure" | "outcome"): FrameSlot | undefined => {
    if (!slot || slot.threshold || slot.groups?.length || slot.categories?.length || slot.components?.length) return slot;
    const found = measuredCondition(slot.text, lookup) ?? (slot.normalized?.label_en ? measuredCondition(slot.normalized.label_en, lookup) : undefined);
    if (!found) return slot;
    const worst = found.operator === "lt" || found.operator === "lte" ? "minimum" as const : "maximum" as const;
    frame.assumptions.push(`“${slot.text}” is analysed by its usual measured definition: ${found.measure} ${SYMBOL[found.operator]} ${found.value} ${found.unit}${role === "outcome" ? " at any time during follow-up" : " in the first 24 hours"}, not the diagnosis code (which records few cases). State another cut-off in the question to change it. （“${slot.text}”按常用的实测定义分析：${found.written_measure}${SYMBOL[found.operator]}${found.value} ${found.unit}，而不是诊断编码（诊断编码记录的病例很少）。如需其他切点，请在问题中写明。）`);
    return { ...slot, text: found.written_measure, qualified_text: slot.qualified_text ?? slot.text, aggregation: worst, threshold: { operator: found.operator, value: found.value, unit: found.unit }, normalized: { label_en: found.measure, category: "laboratory", source: "catalog" } };
  };
  // "高乳酸血症的脓毒症", "sepsis with hyperlactatemia": a measured condition that restricts the population is its cut-off on the first-day
  // value, written the way the population cut-off rule reads it ("乳酸>2 mmol/L的脓毒症").
  const population = frame.population;
  if (population && !population.threshold) {
    const text = population.qualified_text ?? population.text;
    const chinese = text.match(/^(.{2,8}?)(?:的|合并|伴)(.{2,30}?)(?:患者|人群|病人)?$/u);
    const english = text.match(/^(.{3,40}?)\s+(?:with|and)\s+(.{4,30}?)$/iu);
    const [condition, rest] = chinese ? [chinese[1]!, chinese[2]!] : english ? [english[2]!, english[1]!] : [];
    const found = condition ? measuredCondition(condition, lookup) : undefined;
    if (found && rest) {
      const cutoff = `${found.written_measure}${SYMBOL[found.operator]}${found.value} ${found.unit}`;
      const rewritten = chinese ? `${cutoff}的${rest}` : `${rest} with ${cutoff}`;
      frame.population = { text: rewritten, verbatim: population.verbatim, qualified_text: rewritten };
      frame.assumptions.push(`“${condition}” in the population is read by its usual measured definition: ${cutoff} in the first 24 hours. （人群中的“${condition}”按常用实测定义：首 24 小时${cutoff}。）`);
    }
  }
  // "prolonged mechanical ventilation", "机械通气时间延长": the outcome is how long it lasted (a duration), not whether it happened.
  const outcome = frame.outcome;
  if (outcome && !outcome.threshold) {
    const english = outcome.text.match(/^(?:prolonged|longer)\s+(.{3,60})$/iu);
    const chinese = outcome.text.match(/^(?:延长的?)(.{2,20})$|^(.{2,20}?)(?:时间|时长)?延长$/u);
    const core = english?.[1] ?? chinese?.[1] ?? chinese?.[2];
    if (core) {
      const text = english ? `${core} duration` : `${core}时长`;
      frame.outcome = { text, verbatim: false, qualified_text: outcome.text };
      frame.facets = { ...frame.facets, outcome_kind: "value" };
      frame.study_type = frame.study_type === "time_to_event" ? "association" : frame.study_type;
      frame.assumptions.push(`“${outcome.text}” is analysed as the ${english ? core : core} duration (a longer duration means more prolonged); write a cut-off (for example 7 days or more) to make it yes/no. （“${outcome.text}”按${core}时长分析；如需是/否结局请写明切点，如 7 天及以上。）`);
    }
  }
  if (frame.exposure) frame.exposure = apply(frame.exposure, "exposure")!;
  if (frame.outcome) frame.outcome = apply(frame.outcome, "outcome")!;
};
