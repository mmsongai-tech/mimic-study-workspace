import { frameAnalysisKey, nearestAnswerableFrames, type FrameRewrites, type StudyFrame, type StudyType } from "../study-framing/index.js";
import { inQuestionScope } from "./question-scope.js";

/**
 * Adds the nearest answerable aims of every aim of a kind the release does not analyse (study-framing nearestAnswerableFrames)
 * to a question's aims, before mapping, answerability and compilation, so every rewritten aim takes the same steps as a framed
 * one. New aims are numbered after the last aim and follow the aims they come from in their order. A rewrite the question
 * already asks (same analysis key) is not added again; the refused aim points to the aim that asks it. Every refused aim keeps
 * its first rewrite (the one that answers most of it: overall or total effect, use vs no use), so no outcome the question
 * names is dropped; `limit` caps only the further rewrites (subgroups), counted with those first ones, per question.
 * Each refused aim records what it was rewritten into (`reformulated_into`). Aims rewritten by an earlier draft (planning
 * again from saved aims) are left as they are, so nothing is added twice. `limit` 0 or no scope: the aims are unchanged.
 */
export const addNearestAnswerable = (frames: StudyFrame[], allowed: readonly StudyType[] | undefined, limit: number): StudyFrame[] => {
  if (!allowed || limit <= 0) return frames;
  const rewrittenBefore = new Set(frames.flatMap(({ reformulation }) => reformulation ? [reformulation.from_frame_id] : []));
  const sources = frames.filter((frame) => !inQuestionScope(frame, allowed) && !frame.reformulation && !frame.reformulated_into && !rewrittenBefore.has(frame.frame_id));
  if (!sources.length) return frames;
  const candidates = sources.flatMap((source, order) => nearestAnswerableFrames(source, allowed).map(({ frame, priority }, position) => ({ source, frame, priority, order, position })));
  candidates.sort((left, right) => left.priority - right.priority || left.order - right.order || left.position - right.position);
  const existing = new Map(frames.map((frame) => [frameAnalysisKey(frame), frame.frame_id] as const));
  const chosen = new Set<string>();
  const kept: typeof candidates = [];
  const sameAs = new Map<(typeof candidates)[number], string>();
  const leftOut = new Map<string, number>();
  for (const candidate of candidates) {
    const key = frameAnalysisKey(candidate.frame);
    const asked = existing.get(key);
    if (asked) { sameAs.set(candidate, asked); continue; }
    if (chosen.has(key)) continue;
    // Candidates come best first, so a refused aim's first one here is its best rewrite; it is kept whatever the limit.
    const first = !kept.some(({ source }) => source === candidate.source) && ![...sameAs.keys()].some(({ source }) => source === candidate.source);
    if (!first && kept.length >= limit) { leftOut.set(candidate.source.frame_id, (leftOut.get(candidate.source.frame_id) ?? 0) + 1); continue; }
    chosen.add(key); kept.push(candidate);
  }
  // Numbered in the order the refused aims come, each one's rewrites in the order of its rules.
  kept.sort((left, right) => left.order - right.order || left.position - right.position);
  let next = Math.max(0, ...frames.map(({ frame_id }) => Number(frame_id.replace(/^f/u, "")) || 0)) + 1;
  const added = kept.map((candidate) => ({ candidate, frame: { ...candidate.frame, frame_id: `f${next++}` } }));
  const addedFor = new Map(added.map(({ candidate, frame }) => [frameAnalysisKey(candidate.frame), { frame_id: frame.frame_id, source: candidate.source }] as const));
  for (const source of sources) {
    const own = candidates.filter((candidate) => candidate.source === source).sort((left, right) => left.position - right.position);
    const rewrites: FrameRewrites["rewrites"] = [];
    for (const candidate of own) {
      const asked = sameAs.get(candidate);
      const rewritten = asked ? undefined : addedFor.get(frameAnalysisKey(candidate.frame));
      const frameId = asked ?? rewritten?.frame_id;
      if (!frameId || rewrites.some(({ frame_id }) => frame_id === frameId)) continue;
      // `existing`: an aim the question asks itself, or one written for another part of the question.
      rewrites.push({ frame_id: frameId, label: candidate.frame.reformulation!.label, existing: Boolean(asked) || rewritten?.source !== source });
    }
    source.reformulated_into = { rewrites, left_out: leftOut.get(source.frame_id) ?? 0 };
  }
  return [...frames, ...added.map(({ frame }) => frame)];
};
