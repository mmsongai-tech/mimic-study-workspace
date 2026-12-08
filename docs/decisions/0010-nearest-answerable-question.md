# 0010 The nearest answerable question / 最接近的可分析问题

Status: built on `release/pilot-2-nearest-answerable` (2026-11-11) for the owner's review; not merged or published.

## Problem / 问题

Pilot 1 refuses three study types by configuration (`question_scope.allowed_study_types`): dose-response, effect modification
(a subgroup or sex changing the effect) and mediation. A question whose every aim is of these types ended with
"将运行 0 项分析" and a disabled button, for example a question asking whether a treatment's effect on two outcomes differs by sex
(two effect-modification aims, both refused). The researcher had to rewrite the question by hand into a kind the version does
analyse, although the nearest such question follows from the aim's own structure.

## Decision / 决定

An aim of an excluded type is rewritten automatically into the nearest aims of allowed types, by rules on the aim's study type
and structured fields only (facets, slots, the data category the normalizer gave each slot), never by the words of one
question, drug, population or outcome. The user still confirms the plan.

| Excluded type | Rewritten into | Caveat written on the aim |
|---|---|---|
| effect modification | the overall effect of the same exposure vs the same comparator on each outcome, typed as the framing types it (`deriveStudyType`; a drug exposure is a treatment comparison): treatment effect, association, time to event or longitudinal change | 这是整体效应；本版本不检验效应是否因修饰因素不同 / overall effect; whether it differs is not tested |
| effect modification, modifier with a small known set of levels that a StudySpec states as a population condition (sex; a diagnosis present or absent) | additionally the same effect within each level, each modifier on its own, never crossed | 按“修饰因素”分别估计；没有做交互检验，不能据此断定各组效果不同 / estimated separately by the modifier; no interaction test, so this does not show that the effect differs |
| effect modification, any other modifier (age, age bands, BMI, a laboratory value, an unrecognised phrase) | the overall effect only | this version can estimate separately only by sex or by whether a condition is recorded, so only the overall effect is estimated |
| dose-response of a drug or intervention | use vs no use of the same exposure on the same outcome (dose words and amounts removed from the exposure) | 没有分析剂量 / the dose is not analysed |
| dose-response of a measurement | none (there is no "use" to compare) | the aim stays refused with its reason |
| mediation | the total effect of the exposure on the outcome | 没有分析中介部分 / the mediated part is not analysed |
| any type added to the excluded list later | none, unless a rule is added (one entry in `REFORMULATION_RULES`) | |

A modifier written as its levels ("男性"、"女性"; "men", "women") is the sex variable, split once. A condition written with both
levels or as a status ("合并X与不合并X", "有无X", "是否合并X", "X status", "with or without X") is reduced to the condition X by the
framing (`frame-rules.ts` `modifierCondition`, the phrase kept in `qualified_text`), so the normalizer labels X and the subgroup maps
like a population condition; a live check found the whole phrase labelled "Diabetes status", which matched nothing in MIMIC-IV.

A rule's output of another excluded type is rewritten again by that type's rules (an effect-modification aim of a dose question
becomes use vs no use, overall and per sex), up to three steps.

### Where it runs / 在流程中的位置

- `study-framing/nearest-answerable.ts` (`nearestAnswerableFrames`, `REFORMULATION_RULES`): the pure, table-driven rules. Each
  rewritten aim carries `reformulation` (refused aim id, original study type and sub-question, rules applied, bilingual label and
  note) and a plain sub-question of its own; a subgroup is the frame field `subgroup`.
- `question-pipeline/nearest-answerable.ts` (`addNearestAnswerable`): after framing and the split of composite outcomes, before
  answerability, compilation and mapping, so every rewritten aim takes the same steps as a framed one. It numbers new aims after
  the last one, drops a rewrite the question already asks (same analysis key as `dropDuplicateFrames`, the refused aim points to
  that aim), keeps at most `question_scope.nearest_answerable.max_aims_per_question` (default 6; 0 turns it off) with overall
  effects before subgroups, records `reformulated_into` on the refused aim, and adds nothing when planning again from saved aims.
- `question-pipeline/question-scope.ts`: the refused aim stays among the unanswered aims; its reason names what it became (only
  rewrites that are ready), an aim the question already asks, how many the limit left out, or that the rewrite was tried and
  cannot be analysed either. The wording names no place on the page, so it is true on the plan page, the results page and in the
  report.
- StudySpec compiler 1.7.0: a subgroup is one more population condition (`population.subgroup`: Sex in {F} or {M}, or the
  condition present or absent); within one sex, sex is not an adjustment variable.
- Plan page: a card per rewritten part ("问题中的这部分已自动改写 … 已自动改写为下面的分析"), placed above the aims it became; each
  rewritten aim shows the original part, what it was changed to and the caveat. "将运行 N 项分析" counts the rewritten analyses.
  Results page and report: the same provenance on each rewritten analysis; the refused part keeps its reason.

## Contract changes / 契约变更

`contracts/study-framing/study-frame.schema.json`: optional frame fields `subgroup`, `reformulation`, `reformulated_into`
(backend `StudyFrame`, frontend `api-types.ts`, the plan page and the report change with it). Keys elsewhere are unchanged.
Configuration: `question_scope.nearest_answerable.max_aims_per_question` (typed, validated 0–20).

## Not decided here / 未在此决定

- Age groups with a cut-off written in the question (65 岁以上 vs 以下) are expressible as a numeric population condition, but the
  rule treats age as continuous for now (overall effect only). Adding it is one entry in the modifier table.
- Whether a stratified analysis should ever be presented with a test of the difference (it would be effect modification again).

## Review trigger / 复审条件

A release that allows effect modification, dose-response or mediation again; a request to add a rule; or a clinician review
finding that a caveat is not clear enough.
