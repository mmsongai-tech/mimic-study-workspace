import type { PlanOutcome } from "../question-pipeline/index.js";
import { localizeNames, type ZhLabeler } from "./chinese-rendering.js";

/**
 * A methods paragraph a researcher can paste into a report: the data, the target-trial elements of the locked protocol, and what
 * the method that ran actually did (the weighting chosen, the test used), the missing-data rule and the significance level. Every
 * sentence comes from the plan and the result; nothing is added that did not run.
 */
type Language = "zh" | "en";

const outcomeModel = (plan: PlanOutcome, zh: boolean): string => {
  const kind = plan.study_spec.outcome_structure;
  if (kind === "time_to_event") return zh ? "Cox 比例风险模型" : "a Cox proportional-hazards model";
  if (kind === "continuous" || kind === "count") return zh ? "线性回归" : "linear regression";
  return zh ? "logistic 回归" : "logistic regression";
};

const methodDetail = (plan: PlanOutcome, zh: boolean): string => {
  const method = plan.chosen_method ?? ""; const result = plan.result;
  const weighting = result?.diagnostics?.weighting;
  const firstTest = result?.estimates.find(({ measure }) => measure === "test_statistic" || measure === "mean_difference" || measure === "location_shift")?.label;
  if (method === "treatment.iptw" || method === "survival.cox_iptw" || method === "modification.iptw_interaction") {
    const base = zh
      ? "以校正变量建立 logistic 回归估计倾向性评分，计算稳定化逆概率加权（IPTW）权重，并在每组内按第 1 和第 99 百分位截尾；以标准化均差（SMD）< 0.1 判断加权后平衡，若仍不平衡则改用重叠权重，IPTW 结果作为敏感性分析。"
      : "Propensity scores were estimated by logistic regression on the adjustment variables; stabilised inverse probability of treatment weights (IPTW) were truncated at the 1st and 99th percentiles within each group. Balance was judged by standardised mean differences (SMD) < 0.1; if weighting left the groups unbalanced, overlap weights were used and IPTW is reported as a sensitivity analysis.";
    const used = weighting === "overlap" ? (zh ? "本分析加权后仍不平衡，主分析采用重叠权重。" : " In this analysis IPTW left the groups unbalanced, so overlap weights were used for the main estimate.") : "";
    const model = zh ? `加权后以${outcomeModel(plan, zh)}估计效应，采用稳健标准误。` : ` The effect was estimated by weighted ${outcomeModel(plan, zh)} with robust standard errors.`;
    const level = method === "modification.iptw_interaction" ? (zh ? "效应修饰：在修饰因素的每个水平内分别拟合倾向性评分与加权效应，并用 Wald 异质性检验比较各水平的效应。" : " For effect modification, propensity scores and weighted effects were fitted within each level of the modifier and compared with a Wald test of heterogeneity.") : "";
    return `${base}${used}${model}${level}`;
  }
  if (method === "treatment.psm") return zh ? "以校正变量估计倾向性评分，进行 1:1 最近邻匹配，在匹配队列中估计效应。" : "Propensity scores were estimated from the adjustment variables and patients were matched 1:1 by nearest neighbour; the effect was estimated in the matched cohort.";
  if (method.startsWith("regression.")) return zh ? `采用多因素${outcomeModel(plan, zh)}校正上述变量，同时报告未校正结果。` : `Multivariable ${outcomeModel(plan, zh)} adjusted for the variables above; unadjusted estimates are also reported.`;
  if (method === "modification.interaction") return zh ? `在${outcomeModel(plan, zh)}中加入暴露与修饰因素的交互项，以似然比检验（连续结局用 F 检验）判断效应是否因修饰因素而不同，并报告各水平内的效应。` : `An exposure-by-modifier interaction term was added to ${outcomeModel(plan, zh)} and tested with a likelihood-ratio test (F test for a continuous outcome); effects within each level are reported.`;
  if (method === "tests.unadjusted") return zh ? `各组结局采用未校正比较${firstTest ? `（${firstTest}）` : ""}：二分类结局用卡方检验（期望频数 < 5 时用 Fisher 精确检验），连续结局两组用 t 检验或 Wilcoxon 秩和检验、多组用 Kruskal-Wallis 检验；报告各组比例或均值（95% CI）及中位数（四分位距）。` : `Groups were compared without adjustment${firstTest ? ` (${firstTest})` : ""}: a chi-square test for a binary outcome (Fisher's exact test when an expected count was below 5); for a measured outcome a t test or Wilcoxon rank-sum test for two groups and a Kruskal-Wallis test for more. Each group's percentage or mean (95% CI) and median (IQR) are reported.`;
  if (method.startsWith("descriptive.")) return zh ? "描述性分析：比例给出精确（Clopper-Pearson）95% CI，均值给出基于 t 分布的 95% CI；每个特征在有记录的患者中描述。不做组间校正。" : "Descriptive analysis: proportions with exact (Clopper-Pearson) 95% CIs and means with t-based 95% CIs, each characteristic among the patients with a recorded value; no adjustment between groups.";
  if (method.startsWith("prediction.")) return zh ? "按结局分层随机抽取 30% 作为测试集，其余建模；报告测试集 AUC（DeLong 95% CI）、校准图、5 折交叉验证 AUC，并与仅含年龄、性别和合并症的模型比较（配对 DeLong 检验）。只做内部验证。" : "A stratified random 30% of patients formed the test set and the rest the training set; test-set AUC (DeLong 95% CI), a calibration plot and the 5-fold cross-validated AUC are reported, compared with a model of age, sex and comorbidity alone (paired DeLong test). Internal validation only.";
  if (method.startsWith("survival.")) return zh ? "采用 Kaplan-Meier 曲线与 Cox 比例风险模型。" : "Kaplan-Meier curves and Cox proportional-hazards models were used.";
  return plan.method_options?.find(({ method_id }) => method_id === method)?.label[zh ? "zh" : "en"] ?? method;
};

export const methodsText = (plan: PlanOutcome, language: Language, labeler: ZhLabeler | undefined): string | undefined => {
  if (plan.status !== "completed" || plan.result?.status !== "completed") return undefined;
  const zh = language === "zh";
  const spec = plan.study_spec;
  const names = [...(spec.exposure_or_predictors ?? []), ...(spec.outcome ? [spec.outcome] : []), ...(spec.covariates ?? []), ...(spec.characteristics ?? [])].map(({ name }) => name);
  const element = (key: string): string | undefined => {
    const found = plan.protocol?.elements.find((item) => item.key === key);
    if (!found) return undefined;
    return zh && found.emulation_zh ? (labeler ? localizeNames(found.emulation_zh, names, labeler) : found.emulation_zh) : found.emulation;
  };
  const strip = (text: string | undefined): string => (text ?? "").replace(/[。.]\s*$/u, "");
  const sentences: string[] = [];
  sentences.push(zh ? "数据来自 MIMIC-IV 3.1（美国波士顿一家医院 2008–2022 年的成人住院记录），经 PhysioNet 授权使用。" : "Data were from MIMIC-IV version 3.1 (adult admissions to one hospital in Boston, USA, 2008–2022), used under PhysioNet credentialed access.");
  const eligible = element("eligibility"); if (eligible) sentences.push(zh ? `纳入：${strip(eligible)}。` : `Eligible patients: ${strip(eligible)}.`);
  const zero = element("time_zero"); if (zero) sentences.push(zh ? `时间零点：${strip(zero)}。` : `Time zero: ${strip(zero)}.`);
  const treatment = element("treatment"); const comparison = element("comparator");
  if (treatment) sentences.push(zh ? `暴露：${strip(treatment)}${comparison ? `；对照：${strip(comparison)}` : ""}。` : `Exposure: ${strip(treatment)}${comparison ? `; comparison: ${strip(comparison)}` : ""}.`);
  const outcome = element("outcome"); const follow = element("follow_up");
  if (outcome) sentences.push(zh ? `结局：${strip(outcome)}${follow ? `；随访：${strip(follow)}` : ""}。` : `Outcome: ${strip(outcome)}${follow ? `; follow-up: ${strip(follow)}` : ""}.`);
  const adjusted = element("confounders"); if (adjusted && !plan.chosen_method?.startsWith("descriptive.") && plan.chosen_method !== "tests.unadjusted") sentences.push(zh ? `校正变量：${strip(adjusted)}。` : `Adjusted for: ${strip(adjusted)}.`);
  sentences.push(methodDetail(plan, zh));
  sentences.push(zh ? "缺少分析所需变量的患者不纳入模型（完整病例分析）；所有检验为双侧，显著性水平 0.05，给出 95% 置信区间；按 PhysioNet 数据使用规定，少于 10 的人数显示为“<10”。" : "Patients missing a variable the model needed were excluded (complete-case analysis). All tests were two-sided at the 0.05 level with 95% confidence intervals; counts below 10 are shown as \"<10\" under the PhysioNet data use agreement.");
  sentences.push(zh ? `分析由 MIMIC 研究工作台在 R 中完成（方法库 ${plan.result.method_library_version}，方法 ${plan.chosen_method}）。` : `Analyses were run in R by the MIMIC Study Workspace (method library ${plan.result.method_library_version}, method ${plan.chosen_method}).`);
  return sentences.filter(Boolean).join(zh ? "" : " ");
};
