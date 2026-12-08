# 0011 Effect modification offered; coded definitions for common question terms / 提供效应修饰；常见问题术语的编码定义

Status: built on `fix/doc15-answerability` (2026-11-26) for the owner's review; not merged or published.

## Problem / 问题

The owner's second question set (15 questions, not committed: client questions stay out of the repository)
was run verbatim through the pilot.2 rebuild. Graded A (the asked analysis ran and can be reported with its limits), B (something
ran, but not the question asked, or a quality check failed) or C (nothing ran): 2 A, 6 B, 7 C. The failures fell into classes,
none particular to one question:

| Class | Questions | Cause |
|---|---|---|
| Sex or subgroup difference answered without a test | 7 (D01, D02, D05, D11, D12, D13, D14) | effect modification refused by the pilot scope (0010); only per-sex estimates, no interaction test |
| Coded conditions missing from the concept pack | D03, D04, D05, D06, D10, D15 | heart disease (any), obesity, HFpEF / HFrEF had no definition; the ejection-fraction refusal also refused the coded heart-failure types |
| Drug classes missing | D07 (and D06, D15) | RAAS inhibitors, mineralocorticoid receptor antagonists |
| Framing | D04, D05, D11, D12, D13 | a unit (kg/m2) read as a ratio; recurrence read as the event in the same stay; "X预后" left X out of the population; "心血管事件" not split into parts; "不同X水平" matched X variability |
| Head-to-head comparison read as a subgroup | D03 | "不同药物之间的异质性" typed as effect modification with "drug kind" as the modifier |

## Decision / 决定

1. **Effect modification is allowed by default** (`question_scope.allowed_study_types` gains `effect_modification`). Its methods
   existed (`modification.interaction`, `modification.iptw_interaction`: IPTW estimates within each level of the modifier and a Wald
   heterogeneity test of their equality), were used in the October reports, and the multiplicity rule already uses the interaction
   test for these analyses. Dose-response and mediation stay refused and rewritten as in 0010. The rewrite rules stay for any
   type a deployment excludes.
2. **Concept pack 1.12.0** (`scripts/build-core-concepts.py`): `heart_disease` (ICD-9 393–398, 402, 404, 410–414, 416, 420–429;
   ICD-10 I05–I09, I11, I13, I20–I25, I27, I30–I52), `obesity` (obesity codes and the adult BMI ≥ 30 codes V85.3x–V85.4x,
   Z68.3x–Z68.4x; overweight not counted), `heart_failure_preserved_ef` / `heart_failure_reduced_ef` (coded diastolic / systolic
   heart failure 428.3x / 428.2x, I50.3x / I50.2x; combined and unstated types not counted). They are appended to
   `config/derived/diagnosis-order.json`, so the derived layer must be rebuilt (its fingerprint changes; the platform says so).
   All carry "pending clinical review".
3. **MIMIC limitations 1.9.0:** `no_echo_measurements` still refuses a measured ejection fraction (LVEF, "射血分数<40%",
   echocardiography) but lists `except_keywords` for the coded types, which the pack now defines. A rule's `except_keywords` is a new
   optional field of the limitation knowledge base.
4. **Drug classes 1.6.0:** `mineralocorticoid_receptor_antagonists` (C03DA) and `raas_inhibitors` (C09: ACE inhibitors, ARBs,
   sacubitril-valsartan, aliskiren; aldosterone antagonists not included, as the team's questions list them separately).
5. **Framing rules** (type-level, `study-framing/frame-rules.ts`): a unit after a number is not a ratio; a recurrence ("X再发生",
   "复发", "recurrent X") is a readmission with X within 365 days (codes of one stay carry no date); "X预后" restricts the population
   to patients with X; "心血管事件" / "心脏事件" / "cardiac events" take the standard parts like "心血管不良事件", except where the
   question lists its own parts in brackets; "不同X水平" is X's level; a modifier that only names the kind of drug compares the
   listed drugs with each other.

## Consequences / 影响

- The ask page, README and both install guides list seven kinds of question.
- A data limit is still reported as one: when a measurement is recorded only in the ICU, per-drug, per-sex groups can be too small
  for the quality check, and the question stays B (D02).
- Coded HFpEF/HFrEF and obesity are proxies with known under-coding; every report states the definition.
- Rollback: revert the branch; set `allowed_study_types` back to exclude `effect_modification` to restore the pilot.1/pilot.2
  scope without reverting the definitions.

## Second round: 32 unseen questions / 第二轮：32 个新问题

The owner asked that the fixes hold for any similar question, not only these 15. 32 new questions were written in the same style with
other diseases, drugs and wordings, frozen with a checksum before they were run (they are not client questions), and each failure
was fixed by class. Classes found and fixed:

- A population restricted by a laboratory cut-off ("乳酸>2 mmol/L的脓毒症") was read as **age > 2** and the cut-off dropped (silent
  error). The Chinese age rule now needs "年龄" or "岁"; `populationCutoff` makes the measurement a numeric condition.
- An exposure written with a cut-off ("血肌酐>1.5 mg/dL") was analysed as the continuous value under a label that names the cut-off
  (silent error). The exposure now carries the threshold contrast, as outcomes and predictors did.
- "X患者预后" as an outcome became a readmission for "X患者预后"; it is now the vague outcome 预后 with X in the population, and the
  population-disease recurrence rule only fires on an outcome that is the disease itself.
- "人群中" removal split "卒中" (a disease name with 中): phrases are removed whole, never single characters.
- A comparator written in the question ("使用螺内酯与使用依普利酮相比") was dropped by the model and replaced by non-use:
  `statedComparator` reads it from the comparison structure.
- A single cause-specific death outcome now takes the limitation's substitute (all-cause death), as composite components did.
- A heart-failure population with an ejection-fraction cut-off is the coded type it stands for (below 50% reduced, 50% or more preserved).
- Unit words (kg/m2, mg/dL) no longer count as uncovered words of a match; a recurrence keeps the question's language.
- Coverage: drug classes 1.7.0 add 13 common ATC classes (SGLT2 inhibitors, GLP-1 agonists, DPP-4 inhibitors, sulfonylureas,
  biguanides, insulins, loop and thiazide diuretics, nitrates, antiplatelets, heparins, cardiac glycosides, ARNI); concept pack
  1.13.0 adds coded hyperkalemia, hypokalemia, hyponatremia, hypernatremia, hypoglycemia and anemia.
- Statistics: treatment.iptw and survival.cox_iptw use overlap weights when IPTW leaves max SMD > 0.1 (method library 1.5.0), with the
  changed target population stated and IPTW kept as a sensitivity row.
- Upgrade path: the data check reports a derived layer built from earlier definitions (`derived_layer_outdated`); setup with
  BUILD_DERIVED=1 rebuilds it and keeps the old file under a dated name; messages no longer tell people to delete files.

The grader checks that analyses ran, not that a question was read right; the two silent errors were found by reading each plan
against its question, which the final run repeats for every question.

## Third round: classes found by reading the full runs / 第三轮：通读完整运行发现的问题类型

Full run #1 (47 questions) graded 42 A / 3 B / 2 C, and full run #2 graded 42 A / 3 B / 1 C. Reading every plan against its question found
readings the grader had passed. Each was fixed by class:

- A vague prognosis (预后, 结局, prognosis) was offered treatment-purpose readings such as blood-pressure lowering when the population
  had hypertension. Purpose readings now need an effect word (疗效, 效果, effect, response…): `purpose_terms` in the reading catalog 1.1.0.
- A cut-off condition ("EF<40%", "乳酸>2") could be matched to a diagnosis or a drug, which ignores the cut-off or empties the cohort.
  A numeric comparison now matches measured variables only, searched by the measurement's own name. When there is no measured
  variable it is unmapped, with a reason. An ejection-fraction cut-off that became coded HFrEF is not applied a second time.
- A cut-off in brackets after a disease name ("肥胖（BMI≥30）") defines the disease: the coded diagnosis is analysed and the caveat is
  stated. Full-width ＞ and ＜ are read as comparisons.
- "<drug class>种类", "不同<drug class>" and "types of <drug class>" compare the member drugs head to head (`namesDrugKind`).
- A composite outcome left with one datable part becomes that outcome, and duplicate analyses are merged.
- An outcome written as "<disease>患者<outcome>" or "<outcome> in patients with <disease>" (often produced when a vague outcome is replaced
  inside the sentence) moves the disease into the population (`patientOutcome`). Before this fix the disease was read as part of the
  outcome, found in no code, and dropped, so the analysis covered everyone.
- A population cut-off on a reviewed lab value was blocked, because unit evidence needed an online scan of labevents (over the scan
  budget). Measured mappings now declare their recorded `unit` (concept pack entries 1.2.4). A cut-off in that unit runs without
  a profile, and one in another unit is a `UNIT_CONFLICT` that names the recorded unit.
- Upgrade path: an installed store keeps its copy of a built-in entry whose `mapping_version` did not change. So the generated entries
  were raised to 1.2.4. `config/mappings/mimic-iv-core.versions.json` records each entry's version and content digest, and a test fails
  when content changes without a raised version (`npm run mappings:lock` updates the record). Startup also reports built-in entries it
  could not update.

Full run #3 (2026-11-27, final code) graded 44 A / 3 B / 0 C of 47. Reading every plan again, only the two questions above
changed from run #2, both as intended: the population now carries both diseases, and the lab cut-off runs. The three B are data
limits (too few patients on one drug). Counts are in the restricted gate report, not here.
