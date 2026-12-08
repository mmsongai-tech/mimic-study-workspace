/**
 * Cut-offs written by a researcher are often in SI units ("血镁<0.7 mmol/L", "肌酐>177 μmol/L") while MIMIC-IV records most laboratory
 * values in conventional US units (mg/dL). A cut-off compared without conversion silently puts every patient on one side. This module
 * reads a written cut-off into the unit MIMIC-IV records for that analyte: it converts a known unit, says when it cannot, and for a
 * cut-off written without a unit converts only when the number is implausible in MIMIC's unit and exactly one known unit makes it
 * plausible. Analytes not listed here are left as written (durations, scores and vital signs in their usual units).
 */

export interface LocalizedNote { en: string; zh: string }

interface Alternative { units: string[]; factor: number; offset?: number }
interface Analyte {
  id: string;
  name: { en: string; zh: string };
  /** Matched against the mapping's concept id and its English label. */
  pattern: RegExp;
  /** The unit MIMIC-IV records (labevents valueuom), as shown to the researcher. */
  mimic_unit: string;
  /** Other spellings of the MIMIC unit itself. */
  same: string[];
  /** Values a cut-off plausibly takes in the MIMIC unit. */
  typical: [number, number];
  /** value in MIMIC unit = written value × factor + offset. */
  alternatives: Alternative[];
}

const ANALYTES: Analyte[] = [
  { id: "glucose", name: { en: "glucose", zh: "血糖" }, pattern: /\bglucose\b|blood sugar/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [20, 1500], alternatives: [{ units: ["mmol/l"], factor: 18.016 }] },
  { id: "creatinine", name: { en: "creatinine", zh: "肌酐" }, pattern: /\bcreatinine\b(?!.*(?:ratio|clearance|urine))/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [0.1, 25], alternatives: [{ units: ["umol/l"], factor: 1 / 88.42 }, { units: ["mmol/l"], factor: 1000 / 88.42 }] },
  { id: "bilirubin", name: { en: "bilirubin", zh: "胆红素" }, pattern: /bilirubin/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [0.1, 60], alternatives: [{ units: ["umol/l"], factor: 1 / 17.104 }] },
  { id: "bun", name: { en: "urea nitrogen", zh: "尿素氮" }, pattern: /\bbun\b|urea nitrogen|\burea\b/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [2, 250], alternatives: [{ units: ["mmol/l"], factor: 2.801 }] },
  { id: "calcium", name: { en: "calcium", zh: "钙" }, pattern: /^(?!.*(?:ioni[sz]ed|free)).*calcium/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [3, 20], alternatives: [{ units: ["mmol/l"], factor: 4.008 }, { units: ["meq/l"], factor: 2.004 }] },
  { id: "magnesium", name: { en: "magnesium", zh: "镁" }, pattern: /magnesium/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [0.5, 10], alternatives: [{ units: ["mmol/l"], factor: 2.431 }, { units: ["meq/l"], factor: 1.2155 }] },
  { id: "phosphate", name: { en: "phosphate", zh: "磷" }, pattern: /phosph/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [0.5, 20], alternatives: [{ units: ["mmol/l"], factor: 3.097 }] },
  { id: "hemoglobin", name: { en: "haemoglobin", zh: "血红蛋白" }, pattern: /h(?:a)?emoglobin(?!\s*a1c)|\bhgb\b|\bhb\b/iu, mimic_unit: "g/dL", same: ["g/dl"], typical: [2, 25], alternatives: [{ units: ["g/l"], factor: 0.1 }, { units: ["mmol/l"], factor: 1.611 }] },
  { id: "albumin", name: { en: "albumin", zh: "白蛋白" }, pattern: /\balbumin\b(?!.*(?:urine|creatinine))/iu, mimic_unit: "g/dL", same: ["g/dl"], typical: [0.5, 7], alternatives: [{ units: ["g/l"], factor: 0.1 }] },
  { id: "total_cholesterol", name: { en: "total cholesterol", zh: "总胆固醇" }, pattern: /total cholesterol|^cholesterol$/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [30, 1000], alternatives: [{ units: ["mmol/l"], factor: 38.67 }] },
  { id: "ldl", name: { en: "LDL cholesterol", zh: "低密度脂蛋白胆固醇" }, pattern: /\bldl\b|low[- ]density/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [10, 600], alternatives: [{ units: ["mmol/l"], factor: 38.67 }] },
  { id: "hdl", name: { en: "HDL cholesterol", zh: "高密度脂蛋白胆固醇" }, pattern: /\bhdl\b|high[- ]density/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [5, 200], alternatives: [{ units: ["mmol/l"], factor: 38.67 }] },
  { id: "triglycerides", name: { en: "triglycerides", zh: "甘油三酯" }, pattern: /triglycerid/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [10, 10000], alternatives: [{ units: ["mmol/l"], factor: 88.57 }] },
  { id: "lactate", name: { en: "lactate", zh: "乳酸" }, pattern: /lactate|lactic acid/iu, mimic_unit: "mmol/L", same: ["mmol/l", "meq/l"], typical: [0.2, 30], alternatives: [{ units: ["mg/dl"], factor: 1 / 9.008 }] },
  { id: "sodium", name: { en: "sodium", zh: "钠" }, pattern: /sodium/iu, mimic_unit: "mEq/L", same: ["meq/l", "mmol/l"], typical: [90, 200], alternatives: [] },
  { id: "potassium", name: { en: "potassium", zh: "钾" }, pattern: /potassium/iu, mimic_unit: "mEq/L", same: ["meq/l", "mmol/l"], typical: [1, 12], alternatives: [] },
  { id: "chloride", name: { en: "chloride", zh: "氯" }, pattern: /chloride/iu, mimic_unit: "mEq/L", same: ["meq/l", "mmol/l"], typical: [60, 160], alternatives: [] },
  { id: "bicarbonate", name: { en: "bicarbonate", zh: "碳酸氢根" }, pattern: /bicarbonate|\bhco3\b/iu, mimic_unit: "mEq/L", same: ["meq/l", "mmol/l"], typical: [2, 60], alternatives: [] },
  { id: "platelets", name: { en: "platelet count", zh: "血小板计数" }, pattern: /platelet/iu, mimic_unit: "K/uL", same: ["k/ul", "10^9/l", "10^3/ul", "x10^9/l", "thousand/ul"], typical: [1, 2000], alternatives: [{ units: ["/ul", "cells/ul", "/mm3"], factor: 0.001 }] },
  { id: "wbc", name: { en: "white cell count", zh: "白细胞计数" }, pattern: /\bwbc\b|white (?:blood )?cell|leukocyte/iu, mimic_unit: "K/uL", same: ["k/ul", "10^9/l", "10^3/ul", "x10^9/l"], typical: [0.1, 300], alternatives: [{ units: ["/ul", "cells/ul", "/mm3"], factor: 0.001 }] },
  { id: "eosinophil_count", name: { en: "eosinophil count", zh: "嗜酸性粒细胞计数" }, pattern: /eosinophil(?:s)?(?: count|,? absolute)/iu, mimic_unit: "K/uL", same: ["k/ul", "10^9/l", "10^3/ul", "x10^9/l"], typical: [0, 20], alternatives: [{ units: ["/ul", "cells/ul", "/mm3"], factor: 0.001 }] },
  { id: "ionized_calcium", name: { en: "ionized calcium", zh: "离子钙" }, pattern: /ioni[sz]ed calcium|free calcium/iu, mimic_unit: "mmol/L", same: ["mmol/l"], typical: [0.2, 5], alternatives: [{ units: ["mg/dl"], factor: 0.2495 }] },
  { id: "troponin_t", name: { en: "troponin T", zh: "肌钙蛋白T" }, pattern: /troponin/iu, mimic_unit: "ng/mL", same: ["ng/ml", "ug/l"], typical: [0, 25], alternatives: [{ units: ["ng/l", "pg/ml"], factor: 0.001 }] },
  { id: "nt_probnp", name: { en: "NT-proBNP", zh: "NT-proBNP" }, pattern: /probnp|natriuretic/iu, mimic_unit: "pg/mL", same: ["pg/ml", "ng/l"], typical: [5, 70000], alternatives: [{ units: ["pmol/l"], factor: 8.457 }] },
  { id: "fibrinogen", name: { en: "fibrinogen", zh: "纤维蛋白原" }, pattern: /fibrinogen/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [20, 1500], alternatives: [{ units: ["g/l"], factor: 100 }] },
  { id: "d_dimer", name: { en: "D-dimer", zh: "D-二聚体" }, pattern: /d-?\s?dimer/iu, mimic_unit: "ng/mL", same: ["ng/ml", "ug/l"], typical: [50, 70000], alternatives: [{ units: ["mg/l", "ug/ml"], factor: 1000 }] },
  { id: "uric_acid", name: { en: "uric acid", zh: "尿酸" }, pattern: /uric acid|\burate\b/iu, mimic_unit: "mg/dL", same: ["mg/dl"], typical: [0.5, 30], alternatives: [{ units: ["umol/l"], factor: 1 / 59.48 }, { units: ["mmol/l"], factor: 1000 / 59.48 }] },
  { id: "temperature", name: { en: "temperature", zh: "体温" }, pattern: /temperature/iu, mimic_unit: "°C", same: ["°c", "c", "celsius"], typical: [25, 45], alternatives: [{ units: ["°f", "f", "fahrenheit"], factor: 5 / 9, offset: -32 * 5 / 9 }] },
];

/** One spelling per unit: lower case, no spaces, micro as "u", "×10^9/L" and its variants as "10^9/l". */
export const normalizeUnit = (unit: string): string => unit.normalize("NFKC").toLowerCase().replaceAll(/\s+/gu, "")
  .replaceAll(/[µμ]/gu, "u").replaceAll("℃", "°c").replaceAll("℉", "°f").replaceAll("⁹", "^9").replaceAll("³", "^3")
  .replace(/^[x×*]?10\^?9\/l$/u, "10^9/l").replace(/^[x×*]?10\^?3\/ul$/u, "10^3/ul").replace(/^(?:个|cells?)\/(?:ul|mm3|mm\^3)$/u, "cells/ul").replace(/^\/mm\^3$/u, "/mm3");

// A ratio, index, score or variability built from an analyte is not the analyte ("BUN to creatinine ratio", "glucose variability").
const DERIVED = /ratio|index|score|variability|clearance|\bto\b|urine|corrected/iu;
const analyteOf = (subject: { concept_id?: string; label: string }): Analyte | undefined =>
  DERIVED.test(subject.label) ? undefined : ANALYTES.find(({ pattern }) => pattern.test(subject.label) || (subject.concept_id ? pattern.test(subject.concept_id.replaceAll("_", " ")) : false));

export type CutOffConversion =
  | { status: "as_written" }
  | { status: "converted"; convert: (value: number) => number; from_unit: string; unit: string; unit_assumed: boolean }
  | { status: "problem"; note: LocalizedNote };

const round = (value: number): number => Number(value.toPrecision(4));
const format = (value: number): string => String(round(value));

/**
 * How cut-offs written for one variable are read into the unit MIMIC-IV records. `values` are every bound written together (one cut-off,
 * or the bounds of stated groups) and share `written_unit`. `subject` is the resolved mapping (its concept id and English label).
 */
export const cutOffConversion = (subject: { concept_id?: string; label: string }, values: number[], writtenUnit?: string): CutOffConversion => {
  const analyte = analyteOf(subject);
  if (!analyte || !values.length) return { status: "as_written" };
  const unit = writtenUnit?.trim() ? normalizeUnit(writtenUnit) : undefined;
  const mimic = analyte.mimic_unit; const known = analyte.alternatives.flatMap(({ units }) => units[0]!);
  const apply = (alternative: Alternative) => (value: number): number => round(value * alternative.factor + (alternative.offset ?? 0));
  if (unit && analyte.same.includes(unit)) return { status: "as_written" };
  if (unit) {
    const alternative = analyte.alternatives.find(({ units }) => units.includes(unit));
    if (alternative) return { status: "converted", convert: apply(alternative), from_unit: writtenUnit!.trim(), unit: mimic, unit_assumed: false };
    return { status: "problem", note: {
      en: `The unit “${writtenUnit}” written for ${analyte.name.en} cannot be converted; MIMIC-IV records ${analyte.name.en} in ${mimic}. Write the cut-off in ${mimic}${known.length ? ` or ${known.join(", ")}` : ""}.`,
      zh: `${analyte.name.zh}的单位“${writtenUnit}”无法换算；MIMIC-IV 以 ${mimic} 记录${analyte.name.zh}。请用 ${mimic}${known.length ? `或 ${known.join("、")}` : ""} 写切点。`,
    } };
  }
  // No unit written: the numbers stand in MIMIC's unit when they are plausible there; otherwise the one known unit that makes them plausible.
  const [low, high] = analyte.typical; const plausible = (convert: (value: number) => number): boolean => values.every((value) => { const converted = convert(value); return converted >= low && converted <= high; });
  if (plausible((value) => value)) return { status: "as_written" };
  const fits = analyte.alternatives.filter((alternative) => plausible(apply(alternative)));
  if (fits.length === 1) return { status: "converted", convert: apply(fits[0]!), from_unit: fits[0]!.units[0]!, unit: mimic, unit_assumed: true };
  return { status: "problem", note: {
    en: `The cut-off ${values.map(format).join(", ")} for ${analyte.name.en} has no unit and is implausible in ${mimic}, the unit MIMIC-IV records. Write the unit with the cut-off.`,
    zh: `${analyte.name.zh}切点 ${values.map(format).join("、")} 未写单位，按 MIMIC-IV 的记录单位 ${mimic} 不合理。请在切点后写明单位。`,
  } };
};

/** The plan's statement of a conversion: what was written and what is applied. */
export const conversionNote = (subject: { label: string }, conversion: Extract<CutOffConversion, { status: "converted" }>, values: number[]): LocalizedNote => {
  const pairs = values.map((value) => `${format(value)} → ${format(conversion.convert(value))}`).join(", ");
  return conversion.unit_assumed
    ? { en: `The cut-off for ${subject.label} was written without a unit and is implausible in ${conversion.unit}, so it is read as ${conversion.from_unit} and converted to the unit MIMIC-IV records: ${pairs} ${conversion.unit}.`,
      zh: `${subject.label}的切点未写单位，按 ${conversion.unit} 不合理，故按 ${conversion.from_unit} 理解并换算为 MIMIC-IV 记录单位：${pairs} ${conversion.unit}。` }
    : { en: `The cut-off for ${subject.label} written in ${conversion.from_unit} is converted to ${conversion.unit}, the unit MIMIC-IV records: ${pairs}.`,
      zh: `${subject.label}的切点（${conversion.from_unit}）换算为 MIMIC-IV 记录单位 ${conversion.unit}：${pairs}。` };
};
