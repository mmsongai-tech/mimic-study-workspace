# 0012 Runs are automatic; the platform asks only where it is not sure / 自动运行，只在拿不准时询问

Status: built on `fix/doc15-answerability` (2026-11-30) at the owner's request; not merged or published.

## Problem / 问题

The owner decided (2026-11-30) that the platform must work without clinicians adding input: nobody will review plans, mappings or
definitions. Until now every plan waited for the researcher to confirm it, and three kinds of uncertainty were settled silently or left
as notes to check:

- A variable the mapping only partly covered was analysed as the broader concept by default when that concept passed its other
  checks. The dropped words could be the point of the question: a heart-failure readmission written in Chinese was analysed as any
  readmission, labelled as the heart-failure one.
- A drug name not in the drug catalog was translated by the local model, with a note asking the researcher to check it.
- Pack definitions said "pending clinical review", a step nobody will take.

## Decision / 决定

1. **A plan with no open question runs by itself.** The ask page sends `auto_confirm` unless the researcher ticks "Let me check the
   plan before it runs". Reviewing every plan stays available, as an opt-in.
2. **Open questions are defined once** (`question-plan` `openQuestions`): an outcome that names nothing measurable (choose a
   reading), a variable the mapping only partly covers (define it, accept the broader concept, or leave the analysis out), and a drug
   name only the model translated (confirm it or rephrase). A draft with any of them waits (`open_questions` on the run record),
   even when started with `auto_confirm`. The plan page lists them first, under "Your decision is needed"; an answer starts the
   question again with `auto_confirm`, so it then runs without a second confirmation.
3. **No silent broader reading.** The broader concept is only marked as the recommended answer (`default_option`); it is analysed
   only when the researcher accepts it, and the plan and both reports then say it was the researcher's choice.
4. **What is not uncertain is not asked:**
   - rate words (率, 比例, rate, proportion) say how an outcome is summarised, not what it is (match-fidelity rules `fidelity-8`);
   - the expected direction next to an outcome noun ("lower mortality", "死亡率降低") is not part of the outcome; the effect is
     estimated in either direction and the plan says so. Words that only look like directions ("lower limb", 低血压) are kept;
   - a readmission for a diagnosis written in Chinese is named the way the concept pack names it ("365天内因心衰再入院"), and the
     model label form "X readmission" names its diagnosis, so the diagnosis-specific readmission is found;
   - a drug the concept pack names (in Chinese or by another name), a class followed by its members in brackets, and an umbrella
     phrase whose listed members are all known are not model translations.
5. **Definitions no longer wait for review.** Pack entries state their source instead of "pending clinical review" (entries 1.2.5;
   versions locked in `config/mappings/mimic-iv-core.versions.json`). The research-prototype disclaimer (observational associations,
   not for clinical decisions, not externally validated) stays: it is a fact, not a step.

## Consequences / 影响

- A question that the platform reads with certainty goes from asking to results without any click; one with an open question needs
  one answer per open point.
- A batch run with `clarify: first` or `random` still answers readings and mapping questions automatically for tests and records
  that it did. A model-translated drug in such a run still waits, because only a person can say which drug was meant.
- Install guides (macOS, Windows) describe the new flow; the "do not tick Skip review" instruction is gone.
- Rollback: revert the branch. To restore confirm-every-plan without reverting the rest, make the ask page send `auto_confirm: false`
  by default.
