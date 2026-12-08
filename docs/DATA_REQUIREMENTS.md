# 数据要求 / Data requirements

[中文](#中文) · [English](#english)

## 中文

这份说明写给使用 MIMIC 研究工作台的研究者：平台需要什么样的 MIMIC-IV 数据文件，可以怎样整理，什么样的改动会让它出错，以及安装和启动时的“数据检查”会说什么。

### 1. 需要哪个文件

- **一个 zip 文件：** 您本人用 PhysioNet 授权账号下载的 `mimic-iv-3.1.zip`（MIMIC-IV 3.1 页面下方 Files 里的 “Download the ZIP file”）。
- **不要解压。** 平台直接读取 zip 文件；解压后的文件夹不能用。
- 平台按 MIMIC-IV **3.1** 设计和检查。其他版本也许能读，但数据检查会提醒，结果和报告里关于数据的说明可能不准。

### 2. 平台读取哪些表和列

平台只读下面列出的表和列。“必需”的表缺一张、或缺其中一列，平台就不能使用这份数据；“可选”的表缺了，只有用到它的问题会停下。列名必须和 PhysioNet 原版完全一样（全部小写）；表里多出来的列没有关系，列的顺序也没有关系。

**必需的表**（在 zip 里是 `hosp/表名.csv.gz` 或 `icu/表名.csv.gz`）：

| 表 | 内容 | 平台需要的列 |
|---|---|---|
| hosp/patients | 患者基本信息（性别、年龄、死亡日期） | subject_id, gender, anchor_age, anchor_year, dod |
| hosp/admissions | 住院记录（入院和出院时间、住院期间死亡） | subject_id, hadm_id, admittime, dischtime, deathtime, admission_type, race, hospital_expire_flag |
| hosp/diagnoses_icd | 诊断编码（ICD） | subject_id, hadm_id, seq_num, icd_code, icd_version |
| hosp/d_icd_diagnoses | 诊断编码字典 | icd_code, icd_version, long_title |
| hosp/procedures_icd | 操作编码（ICD） | subject_id, hadm_id, icd_code, icd_version |
| hosp/d_icd_procedures | 操作编码字典 | icd_code, icd_version, long_title |
| hosp/labevents | 化验结果 | subject_id, hadm_id, itemid, charttime, valuenum, valueuom |
| hosp/d_labitems | 化验项目字典 | itemid, label, fluid, category |
| hosp/prescriptions | 处方用药 | subject_id, hadm_id, starttime, stoptime, drug, dose_val_rx, dose_unit_rx, route |
| hosp/microbiologyevents | 微生物培养（衍生变量层用它判断脓毒症） | hadm_id, chartdate, charttime |
| hosp/services | 住院科室（衍生变量层用它计算 SAPS II 评分） | hadm_id, transfertime, curr_service |
| icu/icustays | ICU 入科记录 | subject_id, hadm_id, stay_id, intime, outtime, los |
| icu/d_items | ICU 项目字典 | itemid, label, category, linksto |
| icu/chartevents | ICU 生命体征和护理记录 | subject_id, hadm_id, stay_id, itemid, charttime, value, valuenum, valueuom |
| icu/inputevents | ICU 输液和静脉用药 | subject_id, hadm_id, stay_id, itemid, starttime, endtime, amount, amountuom, rate, rateuom |
| icu/outputevents | ICU 出量（例如尿量） | subject_id, hadm_id, stay_id, itemid, charttime, value, valueuom |
| icu/procedureevents | ICU 操作（例如机械通气、透析） | subject_id, hadm_id, stay_id, itemid, starttime, endtime, value |

**可选的表**（缺了不影响其他问题）：

| 表 | 内容 | 缺少时 |
|---|---|---|
| hosp/omr | 门诊测量（体重、身高、BMI、血压） | 问到门诊记录里的体重、身高、BMI 或血压时会停下 |
| hosp/transfers | 转科和病区记录 | 问到病区或转科时会停下 |
| hosp/emar | 电子给药记录 | 问到实际给药记录里的字段时会停下（处方用药照常） |
| hosp/emar_detail | 电子给药记录的明细 | 问到给药明细（剂量、途径）时会停下（处方用药照常） |
| hosp/pharmacy | 药房配药记录 | 问到药房配药字段时会停下 |
| hosp/poe | 医嘱 | 问到医嘱字段时会停下 |
| hosp/poe_detail | 医嘱明细 | 问到医嘱明细时会停下 |
| hosp/hcpcsevents | HCPCS 计费编码 | 问到 HCPCS 计费编码时会停下 |
| hosp/d_hcpcs | HCPCS 编码字典 | 问到 HCPCS 编码名称时会停下 |
| hosp/drgcodes | DRG 分组 | 问到 DRG 分组时会停下 |
| icu/datetimeevents | ICU 日期时间记录（例如置管时间） | 问到 ICU 日期时间类记录时会停下 |
| icu/ingredientevents | ICU 输液成分（例如热量、液体量） | 问到 ICU 输液成分时会停下 |

**平台不读的表：** hosp/provider、icu/caregiver（只有医护人员编号）。

这份清单在平台里只写了一次：`config/data-contract/mimic-iv.json`。安装时建立的“衍生变量层”和“字典索引”、回答问题时挑选病人和读取变量，以及数据检查，都按这份清单读数据。

### 3. 可以这样整理（平台照常工作）

- **给 zip 文件改名**（例如 `mimic.zip`）。安装指南里的命令写的是 `mimic-iv-3.1.zip`，改名后请把命令里 `MIMIC_LOCAL_ARCHIVE=` 后面的路径也改成新名字。衍生变量层会跟着新名字，叫 `mimic-derived.zip`，放在数据文件旁边。如果改名前已经建好衍生变量层，请把它也改成新名字加 `-derived.zip`，或重新运行安装命令。
- **删掉平台不用的表或模块**：可选的表、平台不读的表，以及 ed、note 等其他模块。数据检查会告诉您哪些问题会因此停下。
- **重新压缩**（例如解压后在“访达”里选“压缩”，或在 Windows 里“发送到 → 压缩文件夹”）：
  - 外层的 `mimic-iv-3.1/` 文件夹可以没有，也可以换成别的名字（例如从 PhysioNet 逐个下载的 `physionet.org/files/mimiciv/3.1/`）；
  - 表必须仍在名为 `hosp` 和 `icu` 的文件夹里，文件名不变（全部小写）；
  - `.csv.gz` 可以解压成没有压缩的 `.csv`（文件会大很多）；
  - Windows 自带的压缩对很大的文件有时用 Deflate64 方式，平台的安装步骤读不了，数据检查会指出；在 Windows 上请尽量直接用原版 zip。
- **只保留一部分行**（例如某几年、某些病人）：平台照常运行，但**结果只描述这部分病人**，不能当作整个 MIMIC-IV 的结论；衍生变量层和字典索引要用这份数据重新建立。
- **多出来的文件或列**：平台不读，没有关系。

### 4. 这样会出问题

| 改动 | 结果 |
|---|---|
| 删除列、给列改名、列名改成大写 | 数据检查会停下，并指出是哪张表的哪一列 |
| 改变编码或单位（例如换掉 itemid 编号、把 mg/dL 换算成 µmol/L、改日期格式） | **数据检查只看列名，查不出来**；结果会悄悄出错。请不要这样做 |
| 合并或拆分表（例如把几张表合成一张） | 缺表，数据检查会停下 |
| 从数据库（PostgreSQL、DuckDB 等）导出的文件 | 列名、分隔符、日期格式常常和原版不同；请用 PhysioNet 原版 zip |
| 用 Excel 打开后保存数据表 | 会改日期格式、加 BOM 标记、把逗号换成分号；数据检查能发现后两种，发现不了日期格式 |
| 解压后的文件夹 | 平台只读 zip，会停下 |
| 同一张表放了两份（例如还有一个备份文件夹） | 平台不知道用哪一份，会停下 |
| 带密码的 zip、损坏或没下载完的 zip | 读不出来，会停下 |
| 用 Deflate64 等少见方式重新压缩的 zip（Windows 自带的压缩对大文件有时这样做） | 安装步骤读不了，会停下 |

### 5. 数据检查会说什么

**什么时候运行：** 安装命令的“4. 数据 / Data”一项，以及每次启动工作台（“每次使用”那一步的命令；直接启动服务器时也一样）。它只读 zip 的目录和每张表的第一行（列名），**不读任何数据行，也不显示任何病人数据**，通常几秒钟就完成。

**安装时**，每个问题是一行 `[todo]`（中文），下面一行是英文；提醒是 `[warn]`，不需要处理也能继续；一切正常时是：

```
  [ok]   MIMIC-IV 数据包 / archive …/mimic-iv-3.1.zip（表和列已核对 / tables and columns checked）
```

**启动时**，问题以 `[停止]` / `[Stopped]` 开头，工作台不会启动；提醒以 `[注意]` / `[Note]` 开头，工作台照常启动。

会停下的情况（按上面的提示处理后再运行同一条命令）：

- 不是可读取的 zip，或里面找不到 MIMIC-IV 的表；
- 缺少必需的表（会列出表名和内容；如果在别的位置找到了同名文件，也会说出来）；
- 缺少必需的列（会列出表和列；如果找到了大小写不同的列名，也会说出来）；
- 某张表读不出来（损坏、不完整、带密码），或在 zip 里用了平台读不了的压缩方式（例如 Deflate64），或格式不对（名字是 .gz 但不是 gzip、空文件、带 BOM、用分号或制表符分隔）；
- 同一张表有两份；
- 系统里没有 unzip 命令（Windows 的 Ubuntu 里需要安装）。

只提醒、不停下的情况：

- 缺少可选的表（会说哪些问题会停下）；
- 文件夹或文件名和 PhysioNet 原版不同，但可以读取；
- 没有 `mimic-iv-3.1` 这样标明版本的文件夹，或文件夹名表明是别的版本；
- （启动时）数据文件旁边没有衍生变量层：需要急性肾损伤、eGFR、再入院、SOFA、器官支持等变量的问题会停下；
- 衍生变量层是用另一份数据建的（建层时记录了所用各表的大小和校验值，现在对不上）：请删除数据文件旁边的 `…-derived.zip`，再重新运行安装命令（含 `BUILD_DERIVED=1`）。在这次更新之前建的衍生变量层没有这项记录，不会提醒。

需要单独运行数据检查时（例如帮别人看数据），在平台文件夹里运行：

```
node --import tsx backend/src/entrypoints/data-check.ts --archive "$HOME/mimic/mimic-iv-3.1.zip" --terminal
```

---

## English

This note is for researchers who use the MIMIC Study Workspace: which MIMIC-IV data file the platform needs, how it may be organised, which changes break it, and what the "data check" at install and at start says.

### 1. The file

- **One zip file:** the `mimic-iv-3.1.zip` you downloaded with your own credentialed PhysioNet account ("Download the ZIP file" under Files on the MIMIC-IV 3.1 page).
- **Do not unzip it.** The platform reads the zip directly; an unzipped folder does not work.
- The platform is built and checked on MIMIC-IV **3.1**. Another version may be readable, but the data check says so, and the results and the report's notes on the data may not be accurate.

### 2. The tables and columns the platform reads

The platform reads only the tables and columns below. Without one "required" table, or one of its columns, the platform cannot use the data; without an "optional" table, only the questions that use it stop. Column names must be exactly those of the PhysioNet original (all lower case); extra columns and another column order do not matter.

**Required tables** (in the zip: `hosp/<table>.csv.gz` or `icu/<table>.csv.gz`):

| Table | Content | Columns the platform needs |
|---|---|---|
| hosp/patients | patients (sex, age, date of death) | subject_id, gender, anchor_age, anchor_year, dod |
| hosp/admissions | hospital admissions (admission and discharge times, death in hospital) | subject_id, hadm_id, admittime, dischtime, deathtime, admission_type, race, hospital_expire_flag |
| hosp/diagnoses_icd | diagnosis codes (ICD) | subject_id, hadm_id, seq_num, icd_code, icd_version |
| hosp/d_icd_diagnoses | diagnosis code dictionary | icd_code, icd_version, long_title |
| hosp/procedures_icd | procedure codes (ICD) | subject_id, hadm_id, icd_code, icd_version |
| hosp/d_icd_procedures | procedure code dictionary | icd_code, icd_version, long_title |
| hosp/labevents | laboratory results | subject_id, hadm_id, itemid, charttime, valuenum, valueuom |
| hosp/d_labitems | laboratory item dictionary | itemid, label, fluid, category |
| hosp/prescriptions | prescriptions | subject_id, hadm_id, starttime, stoptime, drug, dose_val_rx, dose_unit_rx, route |
| hosp/microbiologyevents | microbiology cultures (the derived layer uses them for sepsis) | hadm_id, chartdate, charttime |
| hosp/services | hospital services (the derived layer uses them for the SAPS II score) | hadm_id, transfertime, curr_service |
| icu/icustays | ICU stays | subject_id, hadm_id, stay_id, intime, outtime, los |
| icu/d_items | ICU item dictionary | itemid, label, category, linksto |
| icu/chartevents | ICU vital signs and charted observations | subject_id, hadm_id, stay_id, itemid, charttime, value, valuenum, valueuom |
| icu/inputevents | ICU infusions and intravenous drugs | subject_id, hadm_id, stay_id, itemid, starttime, endtime, amount, amountuom, rate, rateuom |
| icu/outputevents | ICU outputs (such as urine) | subject_id, hadm_id, stay_id, itemid, charttime, value, valueuom |
| icu/procedureevents | ICU procedures (such as ventilation and dialysis) | subject_id, hadm_id, stay_id, itemid, starttime, endtime, value |

**Optional tables** (other questions are not affected):

| Table | Content | Without it |
|---|---|---|
| hosp/omr | outpatient measurements (weight, height, BMI, blood pressure) | questions on outpatient weight, height, BMI or blood pressure stop |
| hosp/transfers | ward and unit transfers | questions on wards or transfers stop |
| hosp/emar | electronic medication administration records | questions on fields of the administration records stop (prescriptions still work) |
| hosp/emar_detail | details of the medication administration records | questions on administration details (dose, route) stop (prescriptions still work) |
| hosp/pharmacy | pharmacy orders | questions on pharmacy order fields stop |
| hosp/poe | provider orders | questions on order fields stop |
| hosp/poe_detail | provider order details | questions on order details stop |
| hosp/hcpcsevents | HCPCS billing codes | questions on HCPCS billing codes stop |
| hosp/d_hcpcs | HCPCS code dictionary | questions on HCPCS code names stop |
| hosp/drgcodes | DRG codes | questions on DRG groups stop |
| icu/datetimeevents | ICU date-time records (such as line insertion times) | questions on ICU date-time records stop |
| icu/ingredientevents | ICU infusion ingredients (such as calories and fluid volume) | questions on ICU infusion ingredients stop |

**Tables the platform never reads:** hosp/provider, icu/caregiver (staff identifiers only).

The platform declares this list once, in `config/data-contract/mimic-iv.json`. The derived-variable layer and the dictionary index built at install, the selection of patients and variables when a question is answered, and the data check all read the data by this list.

### 3. Changes that are fine

- **Renaming the zip** (for example `mimic.zip`). The guide's commands name `mimic-iv-3.1.zip`: after a rename, change the path after `MIMIC_LOCAL_ARCHIVE=` in them to the new name. The derived-variable layer follows the new name: `mimic-derived.zip` next to the data file. If the layer was built before the rename, rename it to the new name plus `-derived.zip` as well, or run the install command again.
- **Removing tables or modules the platform does not use:** the optional tables, the tables it never reads, and other modules such as ed or note. The data check says which questions stop as a result.
- **Zipping again** (for example unzipping and then "Compress" in Finder, or "Send to → Compressed (zipped) folder" on Windows):
  - the outer `mimic-iv-3.1/` folder may be missing or have another name (for example `physionet.org/files/mimiciv/3.1/` from a file-by-file PhysioNet download);
  - the tables must stay in folders named `hosp` and `icu`, under their original file names (all lower case);
  - `.csv.gz` files may be uncompressed to `.csv` (they become much larger);
  - Windows' built-in compression sometimes uses Deflate64 for very large files, which the platform's install steps cannot read; the data check says so. On Windows, use the original zip where you can.
- **Keeping only some rows** (for example some years or some patients): the platform runs as usual, but **the results describe only those patients** and are not findings about MIMIC-IV as a whole; build the derived layer and the dictionary index again from that data.
- **Extra files or columns:** ignored.

### 4. Changes that break it

| Change | What happens |
|---|---|
| Removing or renaming a column, or upper-case column names | The data check stops and names the table and the column |
| Changing codes or units (for example other itemid numbers, mg/dL converted to µmol/L, another date format) | **The data check reads only column names and cannot see this**; results would be silently wrong. Do not do this |
| Merging or splitting tables | Tables are missing; the data check stops |
| Files exported from a database (PostgreSQL, DuckDB and others) | Column names, separators and date formats often differ from the original; use the PhysioNet zip |
| Saving a table from Excel | Changes date formats, adds a byte-order mark, replaces commas with semicolons; the data check finds the last two, not the dates |
| An unzipped folder | The platform reads only the zip; it stops |
| Two copies of one table (for example a backup folder) | The platform cannot tell which to use; it stops |
| A password-protected, damaged or incomplete zip | It cannot be read; it stops |
| A zip made again with a rare compression such as Deflate64 (Windows' built-in compression sometimes does this for large files) | The install steps cannot read it; it stops |

### 5. What the data check says

**When it runs:** in item "4. 数据 / Data" of the install command, and every time the workspace starts (the command of the "Every time you use it" step, and also when the server is started directly). It reads only the zip's directory and the first line (the column names) of each table: **no data row is read and no patient data is shown**. It usually takes a few seconds.

**At install**, each problem is a `[todo]` line in Chinese with the English line under it; a note is a `[warn]` line and needs no action; when everything is in place you see:

```
  [ok]   MIMIC-IV 数据包 / archive …/mimic-iv-3.1.zip（表和列已核对 / tables and columns checked）
```

**At start**, a problem starts with `[停止]` / `[Stopped]` and the workspace does not start; a note starts with `[注意]` / `[Note]` and the workspace starts as usual.

It stops (fix what it says, then run the same command again) when:

- the file is not a readable zip, or holds none of the MIMIC-IV tables;
- a required table is missing (named with its content; a file of the same name found elsewhere is named too);
- a required column is missing (table and column named; a column name that differs only in case is named too);
- a table cannot be read (damaged, incomplete, password-protected), is compressed in the zip in a way the platform cannot read (such as Deflate64), or has another format (named .gz but not gzip, empty, a byte-order mark, semicolons or tabs as separators);
- one table is in the zip twice;
- the unzip command is missing (install it in Ubuntu on Windows).

It only notes, and does not stop, when:

- an optional table is missing (it says which questions stop);
- the folders or file names differ from the PhysioNet original but can be read;
- no folder names the version (such as `mimic-iv-3.1`), or the folder names another version;
- (at start) there is no derived-variable layer next to the data file: questions that need acute kidney injury, eGFR, readmission, SOFA, organ support and similar variables stop;
- the derived-variable layer was built from other data (the layer records the size and checksum of each table it was built from, and they no longer match): delete the `…-derived.zip` next to the data file and run the install command again (with `BUILD_DERIVED=1`). A layer built before this update has no such record and gives no note.

To run the data check on its own (for example to look at someone else's data), run this in the platform folder:

```
node --import tsx backend/src/entrypoints/data-check.ts --archive "$HOME/mimic/mimic-iv-3.1.zip" --terminal
```
