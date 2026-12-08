import { notReliablyEstimable, planHeadline, type PlanOutcome, type QuestionRunResult } from "../question-pipeline/index.js";
import { estimateLabel, groupNameZh, type ZhLabeler } from "./chinese-rendering.js";
import { formatCount } from "../small-counts/index.js";

/**
 * A plain-language reading of one completed analysis, for a doctor to read to a patient: natural frequencies ("100 位中约 12 位"),
 * everyday words, an association and never a cause, no statistics words. Built only from numbers the result already reports (each
 * group's rate or average, the main estimate's direction and interval, a model's AUC), so it adds no new estimate. A result that is
 * not reliably estimable gets no reading to pass on.
 */
type Frame = QuestionRunResult["frame_set"]["frames"][number];
type Estimate = NonNullable<PlanOutcome["result"]>["estimates"][number];
export interface PlainReading { zh: string; en: string }

const RATIO = ["odds_ratio", "hazard_ratio", "risk_ratio", "rate_ratio"];
const DIFFERENCE = ["mean_difference", "risk_difference", "location_shift", "coefficient", "beta"];
const per100 = (share: number): number => Math.round(share * 100);
const people = (share: number, zh: boolean): string => {
  const k = per100(share);
  if (k < 1) return zh ? "不到 1 位" : "fewer than 1";
  return zh ? `约 ${k} 位` : `about ${k}`;
};
const plain = (value: number): string => (Math.abs(value) >= 100 ? value.toFixed(0) : Math.abs(value) >= 10 ? value.toFixed(1) : value.toPrecision(2));
const includesNoEffect = (row: Estimate): boolean | undefined => {
  if (row.ci_low === null || row.ci_high === null || !Number.isFinite(row.ci_low) || !Number.isFinite(row.ci_high)) return undefined;
  const none = RATIO.includes(row.measure) ? 1 : 0;
  return row.ci_low <= none && none <= row.ci_high;
};
const chance = (row: Estimate | undefined, zh: boolean): string => {
  const crosses = row ? includesNoEffect(row) : undefined;
  if (crosses === undefined) return "";
  return crosses
    ? (zh ? "这个差别可能只是偶然，不能确定真的存在。" : "This difference may be chance alone; it is not certain that it is real.")
    : (zh ? "这个差别不太像只是偶然。" : "This difference is unlikely to be chance alone.");
};
const closing = (exposure: string, zh: boolean): string => zh
  ? `这是在一家医院的病历记录中看到的关联，不能证明是${exposure}造成的。`
  : `This is an association seen in one hospital's records; it does not show that ${exposure} causes it.`;

export const plainReading = (plan: PlanOutcome, frame: Frame | undefined, labeler: ZhLabeler | undefined): PlainReading | undefined => {
  const result = plan.result;
  if (plan.status !== "completed" || result?.status !== "completed") return undefined;
  if (notReliablyEstimable(plan)) return {
    zh: "这个结果无法可靠估计（某一组的人数或事件太少），不适合转述给患者。",
    en: "This result could not be estimated reliably (a group or its events are too few), so it should not be passed on to patients.",
  };
  const build = (zh: boolean): string => {
    // Recorded sex codes read as words; a rate word on an event ("全因死亡率") is dropped, since the sentence counts the event.
    const SEX: Record<string, { zh: string; en: string }> = { F: { zh: "女", en: "women" }, M: { zh: "男", en: "men" } };
    const name = (text: string | undefined, fallback: string): string => {
      if (!text) return fallback;
      const named = zh && labeler ? estimateLabel(text, labeler) : text;
      return named.replace(/(^|[:：]\s*)(F|M)(?=$|\s|[:：(（])/gu, (_, lead: string, code: string) => `${lead}${SEX[code]![zh ? "zh" : "en"]}`);
    };
    const spec = plan.study_spec;
    // One level of a listed comparison (β受体阻滞剂 among five drug classes) is named by itself, not by the whole list.
    // English names sit inside a sentence: lower-case a capitalised word ("Length of stay"), keep acronyms (ICU, SOFA, PPI).
    // A stated comparator is always named, in the words it was written in: dropping it would compare with "not receiving" instead.
    const inSentence = (text: string): string => zh ? text : text.replace(/\b([A-Z])(?=[a-z])/gu, (letter) => letter.toLowerCase());
    const exposure = inSentence(plan.exposure_level && zh ? name(plan.exposure_level, plan.exposure_level)
      : name(frame?.exposure?.text && zh ? frame.exposure.text : spec.exposure_or_predictors?.[0]?.name, zh ? "这个因素" : "this factor"));
    const outcomeCut = spec.outcome?.contrast?.kind === "threshold" ? spec.outcome.contrast : undefined;
    const SYMBOL = { lt: "<", lte: "≤", gt: ">", gte: "≥" } as const;
    const outcomeBase = inSentence(name(frame?.outcome?.text && zh && !outcomeCut ? frame.outcome.text : spec.outcome?.name, zh ? "这个结局" : "the outcome").replace(zh ? /率$/u : /\s+rate$/iu, ""));
    const outcome = outcomeCut && outcomeCut.operator in SYMBOL ? `${outcomeBase} ${SYMBOL[outcomeCut.operator as keyof typeof SYMBOL]} ${outcomeCut.value}${outcomeCut.unit ? ` ${outcomeCut.unit}` : ""}` : outcomeBase;
    const unit = plan.mapping?.find(({ role }) => role === "outcome")?.selected?.unit;
    const withUnit = (value: string): string => unit ? `${value} ${unit}` : value;
    const headed = planHeadline(plan);
    const parts: string[] = [];
    if (headed.kind === "prediction") {
      const auc = headed.auc?.estimate;
      if (typeof auc !== "number") return "";
      parts.push(zh
        ? `随机挑一位发生了${outcome}和一位没有发生的患者，这个模型约有 ${per100(auc)}% 的机会给前者更高的风险（50% 等于随便猜）。`
        : `Take one patient who had ${outcome} and one who did not: the model gives the first a higher risk about ${per100(auc)}% of the time (50% is a coin toss).`);
      const base = headed.baseline?.estimate;
      if (typeof base === "number") parts.push(zh ? `只用年龄、性别和合并症时约为 ${per100(base)}%。` : `Using only age, sex and other illnesses it is about ${per100(base)}%.`);
      parts.push(zh ? "模型只在这家医院的数据里检验过，用于别处前需要重新检验。" : "The model was checked only on this hospital's data and needs checking again before use elsewhere.");
      return parts.join(zh ? "" : " ");
    }
    if (headed.kind === "description") {
      const total = plan.cohort?.rows ?? result.n_input;
      parts.push(zh ? `共 ${formatCount(total)} 位患者。` : `${formatCount(total)} patients.`);
      const overall = headed.estimates.filter((row) => / \(overall\)$/u.test(row.label)).slice(0, 4);
      for (const row of overall) {
        const label = name(row.label.replace(/ \(overall\)$/u, ""), "");
        if (row.measure === "proportion" && typeof row.estimate === "number") parts.push(zh ? `${label}：每 100 位中${people(row.estimate, true)}。` : `${label}: ${people(row.estimate, false)} in every 100.`);
        else if (row.measure === "mean" && typeof row.estimate === "number") parts.push(zh ? `${label}平均约 ${plain(row.estimate)}。` : `${label}: about ${plain(row.estimate)} on average.`);
      }
      parts.push(zh ? "这些数字只描述这群患者，不说明原因。" : "These numbers only describe this group of patients; they do not explain causes.");
      return parts.join(zh ? "" : " ");
    }
    const main = headed.estimate;
    const diagnostics = result.diagnostics ?? {};
    // The two groups by name: the two sides of a cut-off, a stated comparator, or with and without the exposure (a drug or
    // treatment is used or not, a condition or finding is present or not).
    const contrast = spec.exposure_or_predictors?.[0]?.contrast;
    const category = frame?.exposure?.normalized?.category;
    const treatment = category === "medication" || category === "intervention";
    const SIDES = { lt: ["<", "≥"], lte: ["≤", ">"], gt: [">", "≤"], gte: ["≥", "<"] } as const;
    const cut = contrast?.kind === "threshold" && contrast.operator in SIDES ? { sides: SIDES[contrast.operator as keyof typeof SIDES], value: `${contrast.value}${contrast.unit ? ` ${contrast.unit}` : ""}` } : undefined;
    // A stated comparator drug reads like the exposure: "使用瑞舒伐他汀", "receiving midazolam" (a comparator that already says so is kept).
    const comparatorName = (text: string): string => !treatment || /^(?:使用|未使用|不使用|接受|没有|无)|^(?:receiving|not |no |without |with )/iu.test(text) ? text : zh ? `使用${text}` : `receiving ${text}`;
    const baseName = plan.exposure_level ? exposure : inSentence(name(spec.exposure_or_predictors?.[0]?.name, exposure));
    const withName = cut ? `${zh ? "" : "with "}${baseName} ${cut.sides[0]} ${cut.value}` : treatment ? (zh ? `使用${exposure.replace(/^使用/u, "")}` : `receiving ${exposure}`) : (zh ? `有${exposure.replace(/^有/u, "")}` : `with ${exposure}`);
    const withoutName = cut ? `${zh ? "" : "with "}${baseName} ${cut.sides[1]} ${cut.value}` : frame?.comparator?.text ? comparatorName(inSentence(name(frame.comparator.text, ""))) : treatment ? (zh ? `未使用${exposure.replace(/^使用/u, "")}` : `not receiving ${exposure}`) : (zh ? `没有${exposure.replace(/^有/u, "")}` : `without ${exposure}`);
    const binary = spec.outcome?.contrast?.kind === "binary_presence" || spec.outcome?.contrast?.kind === "threshold";
    const exposed = diagnostics.risk_exposed; const unexposed = diagnostics.risk_unexposed;
    const groupRows = result.estimates.filter(({ term, measure }) => term.startsWith("group:") && (measure === "proportion" || measure === "mean"));
    const weighted = plan.chosen_method?.startsWith("treatment.") || plan.chosen_method === "survival.cox_iptw";
    if (binary && typeof exposed === "number" && typeof unexposed === "number") {
      parts.push(zh
        ? `${withName}的患者，每 100 位中${people(exposed, true)}发生${outcome}；${withoutName}的患者，每 100 位中${people(unexposed, true)}。`
        : `Of every 100 people ${withName}, ${people(exposed, false)} had ${outcome}; of every 100 ${withoutName}, ${people(unexposed, false)}.`);
      if (weighted) parts.push(zh ? "（两组已按年龄、病情等差异做了平衡。）" : "(The groups were balanced for age, illness severity and other differences.)");
    } else if (groupRows.length >= 2) {
      const shown = groupRows.map((row) => {
        const raw = row.label.replace(/ \(n=[^)]*\)$/u, "");
        const group = (zh && labeler ? name(groupNameZh(raw, labeler), "") : name(raw, "")).replace(" >= ", " ≥ ").replace(" <= ", " ≤ ");
        return row.measure === "proportion" && typeof row.estimate === "number"
          ? (zh ? `${group}：100 位中${people(row.estimate, true)}` : `${group}: ${people(row.estimate, false)} in 100`)
          : typeof row.estimate === "number" ? (zh ? `${group}：平均约 ${withUnit(plain(row.estimate))}` : `${group}: about ${withUnit(plain(row.estimate))} on average`) : "";
      }).filter(Boolean);
      parts.push(zh ? `${outcome}：${shown.join("；")}。` : `${outcome}: ${shown.join("; ")}.`);
      const medians = (result.tables.group_outcomes ?? []).filter((row) => typeof row.median === "string");
      if (medians.length) parts.push(zh ? `中位数（一半患者低于这个数）：${medians.map((row) => `${labeler ? groupNameZh(String(row.group), labeler) : String(row.group)} ${String(row.median).split(" ")[0]}`).join("；")}。` : `Median (half the patients are below it): ${medians.map((row) => `${String(row.group)} ${String(row.median).split(" ")[0]}`).join("; ")}.`);
    } else if (main && typeof main.estimate === "number" && RATIO.includes(main.measure)) {
      const up = main.estimate > 1; const size = Math.abs(main.estimate - 1) * 100;
      const continuous = spec.exposure_or_predictors?.[0]?.contrast?.kind === "as_recorded";
      parts.push(continuous
        ? (zh ? `${exposure}越高，${outcome}的可能${up ? "越大" : "越小"}（每升高 1 个单位，几率约${up ? "高" : "低"} ${plain(size)}%）。` : `The higher ${exposure}, the ${up ? "higher" : "lower"} the chance of ${outcome} (odds about ${plain(size)}% ${up ? "higher" : "lower"} per unit).`)
        : (zh ? `${withName}的患者发生${outcome}的几率约${up ? "高" : "低"} ${plain(size)}%（与${withoutName}的患者相比）。` : `Patients ${withName} had about ${plain(size)}% ${up ? "higher" : "lower"} odds of ${outcome} than patients ${withoutName}.`));
    } else if (main && typeof main.estimate === "number" && DIFFERENCE.includes(main.measure)) {
      const up = main.estimate > 0;
      parts.push(zh ? `${withName}的患者，${outcome}平均${up ? "高" : "低"}约 ${withUnit(plain(Math.abs(main.estimate)))}（与${withoutName}的患者相比）。` : `Patients ${withName} had ${outcome} about ${withUnit(plain(Math.abs(main.estimate)))} ${up ? "higher" : "lower"} on average than patients ${withoutName}.`);
    }
    if (headed.kind === "modification") {
      const modifier = name(frame?.modifiers?.[0]?.text, zh ? "亚组" : "subgroup");
      const differs = headed.p_interaction < 0.05;
      parts.push(zh ? `不同${modifier}的患者之间，这个关系${differs ? "看起来不一样" : "没有看到明确的不同"}。` : `Between patients of different ${modifier}, this relation ${differs ? "appears to differ" : "did not clearly differ"}.`);
    }
    if (!parts.length) return "";
    const certainty = chance(main, zh);
    return [...parts, certainty, closing(exposure, zh)].filter(Boolean).join(zh ? "" : " ");
  };
  const zh = build(true); const en = build(false);
  return zh && en ? { zh, en } : undefined;
};
