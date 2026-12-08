# 版本变化 / What changed

> 中文在前，English below. 最新版本在最上面 / newest version first.

## 0.1.0-pilot.3

### 中文

**升级时需要做一次：** 按指南把“一条命令完成安装”那一步的整条命令（含 `BUILD_DERIVED=1`）运行一次。这个版本改变了衍生变量层的格式，
安装会自动重建它（约 10–30 分钟），旧文件改名保留，不会删除。不重建的话，用到住院时长、再入院、SOFA 等变量的问题会停下并提示重建。

**新功能和改进：**

- **自动运行，只在拿不准时问您。** 提出问题后，平台自动制定计划并完成分析。遇到以下情况才会停下来问您：问题里的词只能部分对应到
  MIMIC-IV 的变量；“预后”这类可以有多种理解的词；问题里写的数字或名称计划没有用上（见下一条）。想先看计划再运行，可以勾选“运行前先让我检查计划”。
- **不会悄悄回答另一个问题。** 如果您在问题里写了切点、分组、年龄、时间或药名，而计划没有用到，运行会停下来并告诉您没用到什么，
  而不是换一个相近的问题来回答。
- **按您写的分组比较。** 例如“按入院血钾分组（<3.5、3.5–5.0、>5.0 mmol/L）”，现在按这三组比较，而不是自动分成四分位。
- **单位自动换算。** 您用 mmol/L、µmol/L、g/L 等写的切点，会换算成 MIMIC-IV 记录用的单位（例如血镁、肌酐、血糖、血红蛋白），
  计划里写明换算前后的数值。换算不了的单位会停下并说明。
- **按化验值定义的情况。** 高钾血症、低钠血症、乳酸酸中毒等按常用的化验切点判断（例如血钾 >5），而不是很少被记录的诊断编码；
  您也可以在问题里写自己的切点。
- **更多可分析的问题。** 可以问“某个因素的作用是否因性别或年龄而不同”（效应修饰）；平台暂不支持的问题类型，会给出最接近的可分析问题。
  增加了约 30 项化验和若干常用定义（如低血压、大出血、消化道出血、室性心律失常）；两种同类药物（如阿托伐他汀与瑞舒伐他汀）可以直接比较。
- **结果可以直接放进报告。** 每个结果都有图（组间比较画各组比例或箱线图，描述画每个特征）、各组的人数与比例或均值和中位数表格、
  一段可读给患者听的通俗解读（例如“每 100 位中约 4 位”），以及一段可直接引用的方法描述（数据、纳入、暴露与对照、结局、校正和所用方法）。
  Word、Markdown 和文本报告中英文都有。
- **ICU 患者的住院时长和再入院更准确。** 以前这些按出院记录的项目在 ICU 出科时被截断；现在按整次住院计算（需要上面说的一次重建）。

**仍然存在的限制：**

- 诊断编码没有日期，所以“新发”的结局按这次住院记录的诊断计算。
- 用药按入组后第一天内是否有记录计算；很少有人用的药或治疗（例如溶栓）组太小，结果会标出“组别太小”。
- 有些设计暂不支持，例如每日液体平衡的剂量-反应关系；俯卧位通气没有结构化记录。
- 图中的文字为英文；多数变量定义没有记录单位，平均值不附单位。
- 急性肾损伤分期按入组第一天判断。肌酐本来就高的患者（例如慢性肾病或透析患者，肌酐 ≥4 mg/dL 即算 3 期）会被归入 3 期，所以 3 期的死亡率可能低于 2 期；比较各期时请注意这一点。
- 平台新增的 73 项变量定义（化验、低血压、大出血等）由平台团队定义并用数据核对过，但还没有临床医生审核。变量页标为“待临床审核”，用到它们的计划和报告也会写明。
- 结果是单一医院记录中的关联，不是因果，也不能用于临床决策。

### English

**Once, when upgrading:** run the whole command of the guide's "Install with one command" step once (including `BUILD_DERIVED=1`).
This version changes the format of the derived-variable layer; the install rebuilds it by itself (about 10–30 minutes) and keeps the
old file under another name; nothing is deleted. Without the rebuild, questions that use hospital length of stay, readmission, SOFA
and other derived variables stop and ask for it.

**New and improved:**

- **Runs are automatic and ask only when unsure.** After you ask, the platform plans and runs the analysis. It stops to ask you only
  when a word of your question matches a MIMIC-IV variable only in part, when a word such as "prognosis" can be read several ways, or
  when a number or name you wrote is not used by the plan (next point). Tick "Let me check the plan before it runs" to review the plan first.
- **It does not quietly answer a different question.** If you write a cut-off, groups, an age, a time or a drug name that the plan does
  not use, the run stops and says what was not used, instead of answering a nearby question.
- **Your own groups.** "By admission potassium (<3.5, 3.5–5.0, >5.0 mmol/L)" is now compared in those three groups, not in quartiles.
- **Units converted.** A cut-off written in mmol/L, µmol/L, g/L and similar is converted to the unit MIMIC-IV records (for example
  magnesium, creatinine, glucose, haemoglobin), and the plan states both values. A unit that cannot be converted stops with the reason.
- **Conditions by their lab definition.** Hyperkalaemia, hyponatraemia, lactic acidosis and similar are judged by the usual lab
  cut-off (for example potassium > 5), not by the rarely used diagnosis code; you can write your own cut-off in the question.
- **More questions answered.** You can ask whether an effect differs by sex or age (effect modification); for a question type the
  platform does not support, it offers the nearest one it can analyse. About 30 more lab tests and several common definitions
  (hypotension, major bleeding, gastrointestinal bleeding, ventricular arrhythmia); two drugs of one class (atorvastatin vs
  rosuvastatin) can be compared directly.
- **Results ready for a report.** Every result has a figure (each group's percentage or box plots for a comparison, one panel per
  characteristic for a description), a table of each group's patients and percentage or mean and median, a plain-language reading
  that can be read to a patient ("about 4 in every 100"), and a methods paragraph to paste into a report (data, eligibility,
  exposure and comparison, outcome, adjustment and the method used), in the Word, Markdown and text reports, in Chinese and English.
- **Hospital length of stay and readmission for ICU patients.** These were cut off at ICU discharge before; they now cover the whole
  admission (after the one-time rebuild above).

**Known limits:**

- Diagnosis codes carry no date, so "new-onset" outcomes are the diagnoses recorded on the admission.
- A drug counts as used when it is recorded in the first day after time zero; rare drugs or treatments (thrombolysis, for example)
  give groups that are too small, and the result says so.
- Some designs are not supported yet, such as a dose–response over daily fluid balance; prone positioning is not recorded as
  structured data.
- Text inside the figures is in English; most variable definitions record no unit, so averages are shown without one.
- Acute kidney injury stage is judged on the first day. Patients whose creatinine is high to begin with (chronic kidney disease or
  dialysis, for example; creatinine ≥ 4 mg/dL alone means stage 3) fall into stage 3, so stage 3 can show lower mortality than stage 2.
  Keep this in mind when comparing stages.
- The 73 variable definitions added in this version (lab tests, hypotension, major bleeding and others) were defined and
  checked against the data by the platform team but not yet reviewed by a clinician. The variables page marks them "awaiting clinician
  review", and every plan and report that uses one says so.
- Results are associations in one hospital's records, not effects, and must not be used for clinical decisions.

## 0.1.0-pilot.1

First pilot release. 第一个试点版本。
