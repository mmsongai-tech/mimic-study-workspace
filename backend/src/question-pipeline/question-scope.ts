import type { StudyFrame, StudyType } from "../study-framing/index.js";

/** Plain names of each kind of analysis, used in the reason an aim is outside the release's question scope. */
const KIND_NAMES: Record<StudyType, { en: string; zh: string }> = {
  descriptive: { en: "description", zh: "描述" },
  group_comparison: { en: "group comparison", zh: "组间比较" },
  association: { en: "a measure and an outcome", zh: "指标与结局" },
  treatment_effect: { en: "a treatment and an outcome", zh: "用药与结局" },
  time_to_event: { en: "time to event", zh: "生存分析" },
  longitudinal_change: { en: "change of a measure", zh: "指标的变化" },
  dose_response: { en: "dose-response", zh: "剂量-反应" },
  effect_modification: { en: "whether a subgroup or sex changes the effect", zh: "亚组或性别是否改变疗效" },
  mediation: { en: "mediation", zh: "中介分析" },
  prediction: { en: "prediction", zh: "预测" },
};

/** Whether an aim's study type is inside the release's question scope. */
export const inQuestionScope = (frame: StudyFrame, allowed: readonly StudyType[] | undefined): boolean => !allowed || allowed.includes(frame.study_type);

/**
 * The reason an aim outside the scope shows. When it was rewritten (question-pipeline addNearestAnswerable) the reason names
 * what it became: the rewrites that are planned, an aim the question already asks, and how many were left out by the limit;
 * when no rewrite could be planned it says so. Wording that names no place on the page, so it holds on the plan page, the
 * results page and in the report alike.
 */
const scopeReason = (frame: StudyFrame, frames: StudyFrame[], allowed: readonly StudyType[] | undefined, rest: boolean): { message: string; message_zh: string } => {
  const kind = KIND_NAMES[frame.study_type];
  const rewrites = frame.reformulated_into?.rewrites ?? [];
  const planned = rewrites.filter(({ frame_id }) => frames.some((other) => other.frame_id === frame_id && other.status === "ready" && inQuestionScope(other, allowed)));
  const leftOut = frame.reformulated_into?.left_out ?? 0;
  if (planned.length) {
    const named = (language: "en" | "zh"): string => planned.map(({ label, existing }) => `${label[language]}${existing ? (language === "zh" ? "（问题中已有此分析）" : " (already asked in the question)") : ""}`).join(language === "zh" ? "；" : "; ");
    return {
      message: `This version does not support this kind of analysis (${kind.en}); it was rewritten automatically into the nearest analyses this version supports: ${named("en")}.${leftOut ? ` ${leftOut} more rewritten ${leftOut === 1 ? "analysis was" : "analyses were"} left out to keep the number of analyses small.` : ""}`,
      message_zh: `本版本暂不支持此类分析（${kind.zh}）；已自动改写为本版本能做的最接近的分析：${named("zh")}。${leftOut ? `为控制分析数量，另有 ${leftOut} 项改写未加入。` : ""}`,
    };
  }
  if (rewrites.length) {
    return {
      message: `This version does not support this kind of analysis (${kind.en}). It was rewritten automatically into the nearest analyses this version supports, but those cannot be analysed either; their reasons are listed with them.`,
      message_zh: `本版本暂不支持此类分析（${kind.zh}）。已尝试自动改写为本版本能做的最接近的分析，但改写后的分析也无法进行，原因列在改写后的那部分。`,
    };
  }
  return rest
    ? { message: `This version does not support this kind of analysis (${kind.en}); the rest of the question is analysed as usual.`, message_zh: `本版本暂不支持此类分析（${kind.zh}），其余部分照常分析。` }
    : { message: `This version does not support this kind of analysis (${kind.en}). Choose one of the kinds of question this version supports and rewrite the question in its format.`, message_zh: `本版本暂不支持此类分析（${kind.zh}）。请从本版本支持的问题类型中选一类，按格式改写后重新提交。` };
};

/**
 * The release's question scope, a rule on study types only (never on particular questions): an aim whose type is not
 * allowed is not planned. It stays among the unanswered aims with the reason first; the other aims are planned as usual.
 * `allowed` undefined means every type is allowed. Call it after every other rule has set each aim's status (also the status
 * of aims rewritten from excluded ones): the reason says the rest is analysed only when another aim is in scope and ready,
 * and names the rewrites only when they are ready. Frames saved by an earlier run (re-analysis, `--from-run`) already carry
 * the reason; it is replaced, never added twice.
 */
export const applyQuestionScope = (frames: StudyFrame[], allowed: readonly StudyType[] | undefined): void => {
  const outside = frames.filter((frame) => !inQuestionScope(frame, allowed));
  const rest = frames.some((frame) => inQuestionScope(frame, allowed) && frame.status === "ready");
  for (const frame of outside) {
    frame.status = "needs_clarification";
    frame.ambiguities = frame.ambiguities.filter(({ code }) => code !== "STUDY_TYPE_NOT_SUPPORTED");
    frame.ambiguities.unshift({ code: "STUDY_TYPE_NOT_SUPPORTED", ...scopeReason(frame, frames, allowed, rest) });
  }
};
