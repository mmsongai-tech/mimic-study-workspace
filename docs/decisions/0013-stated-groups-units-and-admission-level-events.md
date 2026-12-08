# 0013 Stated groups, cut-off units and admission-level events / 自定分组、切点单位与住院层面事件

Status: built on `fix/doc15-answerability` (2026-12-04). The owner approved the public contract change (stated groups) and the local
rebuild of the derived layer on 2026-12-04. Not merged or published.

## Problem / 问题

Real-data test rounds found three ways the platform answered a slightly different question without saying so.

- **Stated groups were replaced.** "按入院血钾分组（<3.5、3.5–5.0、>5.0 mmol/L）" was compared in quartiles. The study specification had
  no way to carry a researcher's groups, so the plan could only say the groups were not applied.
- **Cut-offs were compared without units.** "血镁<0.7 mmol/L" would be compared with magnesium values MIMIC-IV records in mg/dL, which
  puts almost every patient on one side of the cut-off. The same holds for creatinine in µmol/L, glucose in mmol/L, haemoglobin in g/L
  and others.
- **Admission-level events were cut off at ICU discharge.** With an ICU stay as time zero, the derived hospital length of stay,
  "discharged alive" and every readmission are recorded at hospital discharge, after the ICU stay ended. The runner bounded them by
  the ICU stay, so hospital length of stay was recorded for 55% of patients in a description of ICU patients.

## Decision / 决定

1. **Study-spec contrast `stated_groups`** (public contract `contracts/research-design/study-spec.schema.json`). A study variable can
   carry the researcher's groups: each has a plain ASCII label ("<3.5", "3.5-5", ">5") and optional lower and upper bounds with
   inclusiveness. A value belongs to the first group whose bounds hold it, and a value outside every group is missing. The framing
   reads groups from a bracket ("（<3.5、3.5–5.0、>5.0 mmol/L）", "年龄（≥65岁 vs <65岁）"), on the exposure of a group comparison or
   description (an association asked "by groups" becomes a group comparison) and on an effect modifier. Two sides of one cut-off
   ("≥300与<300") are that cut-off (a threshold), not two groups.
2. **Cut-offs are converted to the unit MIMIC-IV records** before the execution manifest freezes them (`variable-mapping`
   `cutOffConversion`, applied in `question-pipeline` `convertCutOffs`). Thresholds, stated groups and population cut-offs are covered.
   A known unit is converted and the plan says so. A unit that cannot be converted stops the plan with the reason. A number written
   without a unit stays as written when it is plausible in MIMIC's unit; otherwise it is converted only when exactly one known unit
   makes it plausible (stated), and it stops when none does. Analytes not in the table (durations, scores, vital signs) are left as
   written.
3. **Derived layer format 2.** Events that are facts of the whole admission (hospital length of stay, discharged alive, readmission
   overall and by diagnosis) carry `dischtime`, the discharge time of their admission. The runner already keeps an event recorded on its
   encounter's own row; these events now are such rows. The runner refuses a layer of an older format with the usual rebuild
   instruction (`derived_layer_stale`); `layer.json` records `format`.

## Consequences / 影响

- Users who built the derived layer before this change rebuild it once (the install command with `BUILD_DERIVED=1`); the old file is
  kept under another name.
- Group labels keep the researcher's numbers; the bounds used are in MIMIC's unit and the conversion is listed with the plan's
  assumptions.
- Reversible: removing the contrast kind and the conversion step returns the previous behaviour; the previous layer file is kept next
  to the archive.

## Not decided here / 未在此决定

- Which group is the reference in an adjusted model of stated groups: the group comparison methods report each group's rate and an
  overall test, which needs none.
