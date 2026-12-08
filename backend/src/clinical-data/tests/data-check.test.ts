import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import {
  archiveFingerprint, checkArchiveData, derivedArchivePath, listArchiveEntries, listArchiveMembers, loadDataContract, readMemberHead, streamArchiveRows,
  tableMembers, tableName, type DataCheckOptions, type DataCheckReport,
} from "../index.js";
import { buildZip, SCHEMA_COLUMNS, syntheticMimicMembers, syntheticMimicZip, type SyntheticArchiveOptions, type ZipMember } from "./synthetic-mimic-archive.js";
import { DERIVED_LAYER_FORMAT } from "../derived-layer.js";

const hasUnzip = spawnSync("/bin/sh", ["-c", "command -v unzip"]).status === 0;
const python = ["python3"].find((command) => spawnSync(command, ["--version"]).status === 0);
const scripts = fileURLToPath(new URL("../../../../scripts/", import.meta.url));
const install_step = { zh: "安装指南里“一条命令完成安装”那一步", en: `the guide's "Install with one command" step` };
const options = (step: DataCheckOptions["step"] = "install", builds: DataCheckOptions["builds"] = []): DataCheckOptions => ({ step, install_step, builds });

/** Writes a zip into a fresh temporary folder and checks it. */
const check = async (zip: Buffer, step: DataCheckOptions["step"] = "install", name = "mimic-iv-3.1.zip", extra?: (folder: string) => Promise<void>): Promise<{ report: DataCheckReport; archive: string; folder: string }> => {
  const folder = await mkdtemp(join(tmpdir(), "data-check-"));
  const archive = join(folder, name); await writeFile(archive, zip);
  await extra?.(folder);
  return { report: await checkArchiveData(archive, options(step)), archive, folder };
};
const codes = (report: DataCheckReport): string[] => report.findings.map(({ level, code }) => `${level}:${code}`);
const withZip = async (zip: Buffer, body: (result: { report: DataCheckReport; archive: string; folder: string }) => Promise<void> | void, step: DataCheckOptions["step"] = "install", name?: string): Promise<void> => {
  const result = await check(zip, step, name);
  try { await body(result); } finally { await rm(result.folder, { recursive: true, force: true }); }
};

const skip = !hasUnzip && "unzip is not installed";

test("a zip with every table of the contract and its columns passes, stored or deflated, without a finding", { skip }, async () => {
  for (const method of ["stored", "deflated"] as const) {
    await withZip(syntheticMimicZip({ method }), ({ report }) => { assert.deepEqual(report, { verdict: "ok", findings: [] }, method); });
  }
});

test("a missing required table blocks, naming it and what it holds; a zip without MIMIC tables is not the archive", { skip }, async () => {
  await withZip(syntheticMimicZip({ omit: ["hosp/labevents", "icu/chartevents"] }), ({ report }) => {
    assert.equal(report.verdict, "block"); assert.deepEqual(codes(report), ["block:tables_missing"]);
    const [missing] = report.findings;
    assert.ok(missing!.zh.startsWith("数据包里缺少平台必需的表：hosp/labevents（化验结果）、icu/chartevents（ICU 生命体征和护理记录）。"), missing!.zh);
    assert.ok(missing!.en.startsWith("The data file lacks tables the platform needs: hosp/labevents (laboratory results), icu/chartevents (ICU vital signs and charted observations)."), missing!.en);
    assert.match(missing!.zh, /docs\/DATA_REQUIREMENTS\.md/u);
  });
  await withZip(buildZip([{ name: "data/a.csv", data: "a,b\n" }]), ({ report, archive }) => {
    assert.deepEqual(codes(report), ["block:not_mimic_archive"]);
    assert.equal(report.findings[0]!.zh, `${archive} 里找不到 MIMIC-IV 的表（例如 hosp/admissions.csv.gz、icu/icustays.csv.gz），不是 MIMIC-IV 数据包。请使用从 PhysioNet 下载的 mimic-iv-3.1.zip。`);
  });
  // Flattened into one folder: the tables are found by name and the message says where they must be.
  await withZip(buildZip(syntheticMimicMembers({ prefix: "" }).map((member) => ({ ...member, name: `all/${member.name.split("/").at(-1)}` }))), ({ report }) => {
    assert.deepEqual(codes(report), ["block:tables_missing"]);
    assert.match(report.findings[0]!.zh, /找到了 all\/[a-z_]+\.csv\.gz、.*每张表必须是名为 hosp 或 icu 的文件夹里的“表名\.csv\.gz”（或 \.csv）/u);
  });
});

test("a missing or renamed required column blocks, naming the table and the column", { skip }, async () => {
  const labevents = SCHEMA_COLUMNS.get("hosp/labevents")!;
  await withZip(syntheticMimicZip({ columns: { "hosp/labevents": labevents.filter((column) => column !== "valueuom").map((column) => column === "valuenum" ? "VALUENUM" : column) } }), ({ report }) => {
    assert.deepEqual(codes(report), ["block:columns_missing"]);
    const [finding] = report.findings;
    assert.ok(finding!.zh.startsWith("mimic-iv-3.1/hosp/labevents.csv.gz 缺少这些列：valuenum、valueuom。（找到了 VALUENUM：列名要和原版完全一样，全部小写，没有空格。）"), finding!.zh);
    assert.ok(finding!.en.startsWith("mimic-iv-3.1/hosp/labevents.csv.gz lacks these columns: valuenum, valueuom. (Found VALUENUM:"), finding!.en);
  });
  // Extra columns and another column order are fine: the readers match columns by name.
  await withZip(syntheticMimicZip({ columns: { "hosp/labevents": ["note", ...[...labevents].reverse()] } }), ({ report }) => { assert.equal(report.verdict, "ok"); });
});

test("a missing optional table warns with the questions that stop and does not block", { skip }, async () => {
  await withZip(syntheticMimicZip({ omit: ["hosp/omr", "icu/ingredientevents", "hosp/provider"] }), ({ report }) => {
    assert.equal(report.verdict, "warn"); assert.deepEqual(codes(report), ["warn:optional_tables_missing"]);
    assert.equal(report.findings[0]!.zh, "数据包里没有这些可选的表：hosp/omr——问到门诊记录里的体重、身高、BMI 或血压时会停下；icu/ingredientevents——问到 ICU 输液成分时会停下。其余问题照常，不需要处理。");
    assert.equal(report.findings[0]!.en, "The data file has none of these optional tables: hosp/omr: questions on outpatient weight, height, BMI or blood pressure stop; icu/ingredientevents: questions on ICU infusion ingredients stop. Everything else works; nothing needs to be done.");
  });
});

test("a renamed zip, another top folder, no top folder or the PhysioNet download folders warn about layout and version only", { skip }, async () => {
  await withZip(syntheticMimicZip({ prefix: "my data/" }), ({ report }) => {
    assert.equal(report.verdict, "warn"); assert.deepEqual(codes(report), ["warn:layout_differs", "warn:version_unknown"]);
    assert.match(report.findings[0]!.zh, /原版是 mimic-iv-3\.1\/hosp\/[a-z_]+\.csv\.gz，这里是 my data\/hosp\/[a-z_]+\.csv\.gz），但平台可以读取，不需要处理。$/u);
    assert.ok(report.findings[1]!.zh.startsWith("数据包里没有 mimic-iv-3.1 这样标明版本的文件夹"), report.findings[1]!.zh);
  }, "install", "我的数据.zip");
  await withZip(syntheticMimicZip({ prefix: "" }), ({ report }) => { assert.deepEqual(codes(report), ["warn:layout_differs", "warn:version_unknown"]); }, "install", "mimic");
  await withZip(syntheticMimicZip({ prefix: "physionet.org/files/mimiciv/3.1/" }), ({ report }) => { assert.deepEqual(codes(report), ["warn:layout_differs"]); });
  await withZip(syntheticMimicZip({ prefix: "mimic-iv-2.2/" }), ({ report }) => {
    assert.deepEqual(codes(report), ["warn:layout_differs", "warn:version_differs"]);
    assert.ok(report.findings[1]!.zh.startsWith("数据包的文件夹名表明这是 MIMIC-IV 2.2。"), report.findings[1]!.zh);
  });
  // macOS metadata next to the tables is never taken for a table.
  await withZip(buildZip(syntheticMimicMembers({ extra: [{ name: "__MACOSX/mimic-iv-3.1/hosp/._labevents.csv.gz", data: "metadata" }, { name: "__MACOSX/mimic-iv-3.1/hosp/labevents.csv.gz", data: "metadata" }] })), ({ report }) => {
    assert.deepEqual(report, { verdict: "ok", findings: [] });
  });
});

test("uncompressed .csv members are read by the check and the readers, and only the layout differs", { skip }, async () => {
  const zip = syntheticMimicZip({ extension: ".csv", method: "deflated", rows: { "icu/icustays": "1,2,3,MICU,MICU,2180-01-01 00:00:00,2180-01-02 00:00:00,1\n" } });
  await withZip(zip, async ({ report, archive }) => {
    assert.deepEqual(codes(report), ["warn:layout_differs"]);
    assert.match(report.findings[0]!.en, /this file has mimic-iv-3\.1\/[a-z]+\/[a-z_]+\.csv\)/u);
    const members = await listArchiveMembers(archive);
    const [icustays] = tableMembers(members, "icu", "icustays");
    assert.equal(icustays, "mimic-iv-3.1/icu/icustays.csv");
    const rows = []; for await (const row of streamArchiveRows(archive, icustays!)) rows.push(row);
    assert.deepEqual(rows.map((row) => [row.stay_id, row.intime]), [["3", "2180-01-01 00:00:00"]]);
  });
});

test("unreadable members and formats the readers cannot use block, naming the member and the fix", { skip }, async () => {
  const replace = (table: string, member: Partial<ZipMember>): Buffer => buildZip(syntheticMimicMembers().map((item) => item.name === `mimic-iv-3.1/${table}.csv.gz` ? { ...item, ...member } : item));
  const header = (table: string): string => `${SCHEMA_COLUMNS.get(table)!.join(",")}\n`;
  const damaged = gzipSync(header("hosp/admissions")); damaged.fill(0xff, 10, 40);
  const cases: Array<[string, Buffer, string, RegExp]> = [
    ["damaged gzip", replace("hosp/admissions", { data: damaged }), "block:member_unreadable", /^数据包里的 mimic-iv-3\.1\/hosp\/admissions\.csv\.gz 读不出来（文件可能损坏或不完整，或用了平台不支持的压缩方式）。请从 PhysioNet 重新下载 mimic-iv-3\.1\.zip。$/u],
    ["damaged optional table", replace("hosp/omr", { data: damaged }), "block:member_unreadable", /或者把这张可选的表从 zip 里删掉。$/u],
    ["plain text named .gz", replace("hosp/admissions", { data: header("hosp/admissions") }), "block:member_format", /名字以 \.gz 结尾，但内容不是 gzip 压缩的 CSV/u],
    ["byte-order mark", replace("hosp/admissions", { data: gzipSync(`\uFEFF${header("hosp/admissions")}`) }), "block:member_format", /开头带有 BOM 标记/u],
    ["semicolons", replace("hosp/admissions", { data: gzipSync(header("hosp/admissions").replaceAll(",", ";")) }), "block:member_format", /用分号分隔各列，平台只能读逗号分隔的 CSV/u],
    ["tabs", replace("hosp/admissions", { data: gzipSync(header("hosp/admissions").replaceAll(",", "\t")) }), "block:member_format", /用制表符分隔各列/u],
    ["empty", replace("hosp/admissions", { data: Buffer.alloc(0) }), "block:member_format", /是空的，没有表头/u],
    ["no line break", replace("hosp/admissions", { data: gzipSync("x".repeat(1_100_000)) }), "block:member_format", /开头很长一段都没有换行/u],
  ];
  for (const [name, zip, code, zh] of cases) await withZip(zip, ({ report }) => {
    assert.deepEqual(codes(report), [code], name); assert.match(report.findings[0]!.zh, zh, name);
    assert.doesNotMatch(report.findings[0]!.en, /\p{Script=Han}/u, name);
  });
  // A compression Python cannot read (Deflate64, which Windows' own compression can use for large files): named from the directory.
  await withZip(replace("icu/chartevents", { method: 9 }), ({ report }) => {
    assert.deepEqual(codes(report), ["block:member_format"]);
    assert.match(report.findings[0]!.zh, /^mimic-iv-3\.1\/icu\/chartevents\.csv\.gz 在 zip 里用 \S+ 方式压缩（Windows 自带的压缩对大文件有时这样做），平台的安装步骤读不了。/u);
  });
  if (python) await withZip(replace("icu/chartevents", { method: 9 }), ({ archive }) => {
    const result = spawnSync(python, ["-I", "-c", "import sys, zipfile; sys.path.insert(0, sys.argv[1]); import mimic_archive; mimic_archive.open_table(zipfile.ZipFile(sys.argv[2]), 'chartevents').read(1)", scripts, archive], { encoding: "utf8" });
    assert.notEqual(result.status, 0); assert.match(result.stderr, /NotImplementedError|compression method/iu);
  });
  // A .csv member that holds gzip bytes, and two copies of one table.
  await withZip(buildZip(syntheticMimicMembers().map((item) => item.name.endsWith("/hosp/admissions.csv.gz") ? { ...item, name: "mimic-iv-3.1/hosp/admissions.csv" } : item)), ({ report }) => {
    assert.deepEqual(codes(report), ["block:member_format", "warn:layout_differs"]); assert.match(report.findings[0]!.zh, /请把它改名为 admissions\.csv\.gz/u);
  });
  await withZip(buildZip(syntheticMimicMembers({ extra: [{ name: "backup/hosp/patients.csv.gz", data: gzipSync(header("hosp/patients")) }] })), ({ report }) => {
    assert.deepEqual(codes(report), ["block:table_duplicated"]);
    assert.equal(report.findings[0]!.zh, "数据包里有 2 份 hosp/patients：mimic-iv-3.1/hosp/patients.csv.gz、backup/hosp/patients.csv.gz。平台不知道该用哪一份。请只保留一份（PhysioNet 原版是 mimic-iv-3.1/hosp/patients.csv.gz）。");
  });
  // Not a zip at all: the words of the earlier shell check.
  const folder = await mkdtemp(join(tmpdir(), "data-check-"));
  try {
    const archive = join(folder, "mimic-iv-3.1.zip"); await writeFile(archive, "not a zip");
    assert.deepEqual(await checkArchiveData(archive, options()), { verdict: "block", findings: [{ level: "block", code: "archive_unreadable", zh: `${archive} 不是可读取的 zip 文件（可能没有下载完整）。请从 PhysioNet 重新下载 mimic-iv-3.1.zip。`, en: `${archive} is not a readable zip file (the download may be incomplete). Download mimic-iv-3.1.zip from PhysioNet again.` }] });
    // Password-protected (made with the zip command where it exists): unreadable at once, never a password prompt.
    if (spawnSync("/bin/sh", ["-c", "command -v zip"]).status === 0) {
      const tables = join(folder, "tables"); await mkdir(join(tables, "mimic-iv-3.1", "hosp"), { recursive: true });
      for (const member of syntheticMimicMembers()) await writeFile(join(tables, member.name), member.data).catch(async () => { await mkdir(join(tables, member.name, ".."), { recursive: true }); await writeFile(join(tables, member.name), member.data); });
      const locked = join(folder, "locked.zip");
      assert.equal(spawnSync("zip", ["-q", "-r", "-P", "synthetic", locked, "mimic-iv-3.1"], { cwd: tables }).status, 0);
      const report = await checkArchiveData(locked, options());
      assert.equal(report.verdict, "block"); assert.ok(report.findings.every(({ code }) => code === "member_unreadable"), JSON.stringify(codes(report)));
    }
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("the header read stops after the first line and never returns a data row", { skip }, async () => {
  const rows = Array.from({ length: 2000 }, (_, index) => `${index},row`).join("\n");
  await withZip(syntheticMimicZip({ rows: { "hosp/d_labitems": `${rows}\n` } }), async ({ archive }) => {
    const head = await readMemberHead(archive, "mimic-iv-3.1/hosp/d_labitems.csv.gz");
    assert.deepEqual(head, { kind: "line", line: SCHEMA_COLUMNS.get("hosp/d_labitems")!.join(",") });
  });
});

/** A derived layer next to the archive whose layer.json records the given tables and fingerprint. */
const derivedLayer = (fingerprint?: { tables: string[]; value: string }, format: number | null = DERIVED_LAYER_FORMAT): Buffer => buildZip([
  { name: "derived/derived_events.csv.gz", data: gzipSync("subject_id,hadm_id,stay_id,itemid,charttime,valuenum\n") },
  { name: "derived/layer.json", data: JSON.stringify({ ...(format !== null ? { format } : {}), diagnosis_fingerprint: "0", items: [], ...(fingerprint ? { archive_tables: fingerprint.tables, archive_fingerprint: fingerprint.value } : {}) }) },
]);

test("at start, a derived layer that is missing or may be from other data warns; one built from this data does not", { skip }, async () => {
  const contract = await loadDataContract();
  const tables = contract.tables.filter(({ used_by }) => used_by.includes("derived_layer")).map(tableName).sort();
  const fingerprintOf = async (archive: string): Promise<string> => {
    const [members, entries] = await Promise.all([listArchiveMembers(archive), listArchiveEntries(archive)]);
    return archiveFingerprint(tables.map((table) => { const [module, name] = table.split("/") as [string, string]; return { table, ...entries.get(tableMembers(members, module, name)[0]!)! }; }));
  };
  const original = syntheticMimicZip();
  const folder = await mkdtemp(join(tmpdir(), "data-check-derived-"));
  try {
    const archive = join(folder, "mimic-iv-3.1.zip"); await writeFile(archive, original);
    const start = (): Promise<DataCheckReport> => checkArchiveData(archive, options("start"));
    // Missing: at start only (setup builds it in its own step).
    assert.deepEqual(codes(await start()), ["warn:derived_layer_missing"]);
    assert.ok((await start()).findings[0]!.zh.includes(`没有找到衍生变量层 ${join(folder, "mimic-iv-3.1-derived.zip")}`));
    assert.deepEqual(codes(await checkArchiveData(archive, options("install"))), []);
    // Built from this data: nothing; a layer from before the fingerprint was recorded: nothing either.
    const value = await fingerprintOf(archive);
    await writeFile(derivedArchivePath(archive), derivedLayer({ tables, value }));
    assert.deepEqual(await start(), { verdict: "ok", findings: [] });
    await writeFile(derivedArchivePath(archive), derivedLayer());
    assert.deepEqual(await start(), { verdict: "ok", findings: [] });
    // The same tables re-zipped under another folder and deflated: still the same data (only the layout and version notes).
    await writeFile(derivedArchivePath(archive), derivedLayer({ tables, value }));
    await writeFile(archive, syntheticMimicZip({ prefix: "data/", method: "deflated" }));
    assert.deepEqual(codes(await start()), ["warn:layout_differs", "warn:version_unknown"]);
    // One table changed: the layer may be from other data, at start and at install (setup shows it under the derived layer). The note
    // does not state other data as a fact: unpacking or compressing a table again changes what the zip records, too.
    await writeFile(archive, syntheticMimicZip({ rows: { "hosp/admissions": "1,2\n" } }));
    for (const step of ["start", "install"] as const) {
      const report = await checkArchiveData(archive, options(step));
      assert.deepEqual(codes(report), ["warn:derived_layer_other_data"], step);
      assert.equal(report.findings[0]!.zh, `衍生变量层 ${derivedArchivePath(archive)} 和现在的数据文件对不上：建层时记录的各表大小和校验值，和数据文件里现在的不一样。如果您只是把 .csv.gz 解压成 .csv 或重新压缩过，数据没变，也会看到这条提醒，可以不处理。如果数据确实换过（例如换了版本，或只保留了一部分病人），用到衍生变量的结果会和现在的数据对不上：请删除 ${derivedArchivePath(archive)}，再复制安装指南里“一条命令完成安装”那一步的整条命令（含 BUILD_DERIVED=1）重新运行。`);
      assert.match(report.findings[0]!.en, /If you only unpacked \.csv\.gz to \.csv or compressed the files again, the data is unchanged and you will still see this note/u);
      assert.doesNotMatch(report.findings[0]!.zh, /是用另一份数据建的/u);
    }
    // The same tables unpacked from .csv.gz to .csv: the data are unchanged, but the zip records other sizes and checksums, so the same
    // note (which names this case) appears with the layout note.
    await writeFile(archive, syntheticMimicZip({ extension: ".csv" }));
    assert.deepEqual(codes(await start()), ["warn:layout_differs", "warn:derived_layer_other_data"]);
    // A table only the derived layer reads is gone: answering questions does not need it, so the start goes on with a note that the
    // layer cannot be built again (and cannot be compared); the install blocks only when it is about to build the layer.
    await writeFile(archive, syntheticMimicZip({ omit: ["hosp/services"] }));
    assert.deepEqual(codes(await start()), ["warn:build_tables_missing"]);
    assert.ok((await start()).findings[0]!.zh.startsWith("数据包里没有这些表：hosp/services（住院科室（衍生变量层用它计算 SAPS II 评分））。回答问题时不读它们，只有建立衍生变量层时需要"), (await start()).findings[0]!.zh);
    assert.deepEqual(codes(await checkArchiveData(archive, options("install"))), ["warn:build_tables_missing"]);
    assert.deepEqual(codes(await checkArchiveData(archive, options("install", ["dictionary_index"]))), ["warn:build_tables_missing"]);
    const building = await checkArchiveData(archive, options("install", ["derived_layer"]));
    assert.deepEqual(codes(building), ["block:tables_missing"]);
    assert.match(building.findings[0]!.zh, /^数据包里缺少平台必需的表：hosp\/services（住院科室（衍生变量层用它计算 SAPS II 评分））。/u);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("a derived layer built from earlier diagnosis definitions is outdated, at start and at install, with the rebuild named", { skip }, async () => {
  const folder = await mkdtemp(join(tmpdir(), "data-check-outdated-"));
  try {
    const archive = join(folder, "mimic-iv-3.1.zip"); await writeFile(archive, syntheticMimicZip());
    await writeFile(derivedArchivePath(archive), derivedLayer());
    const expected = (step: "start" | "install", fingerprint: string): Promise<DataCheckReport> => checkArchiveData(archive, { ...options(step), expected_diagnosis_fingerprint: fingerprint });
    // The layer records "0": the same definitions give no note, other definitions the outdated note.
    assert.deepEqual(codes(await expected("start", "0")), []);
    for (const step of ["start", "install"] as const) {
      const report = await expected(step, "1a2b3c");
      assert.deepEqual(codes(report), ["warn:derived_layer_outdated"], step);
      assert.match(report.findings[0]!.zh, /旧版本的诊断定义/u); assert.match(report.findings[0]!.en, /BUILD_DERIVED=1/u);
      assert.match(report.findings[0]!.en, /keeps the old file under another name/u, "the old layer is kept, never deleted");
    }
    // A layer of an older format (pilot.1 wrote none) is outdated even with the same definitions: the runner refuses it.
    for (const format of [null, 1]) {
      await writeFile(derivedArchivePath(archive), derivedLayer(undefined, format));
      const report = await expected("install", "0");
      assert.deepEqual(codes(report), ["warn:derived_layer_outdated"], `format ${format}`);
      assert.match(report.findings[0]!.zh, /旧版平台/u); assert.match(report.findings[0]!.en, /BUILD_DERIVED=1/u);
    }
    // The setup script rebuilds an outdated layer and keeps the old one.
    const setup = await readFile(new URL("../../../../scripts/setup-new-machine.sh", import.meta.url), "utf8");
    assert.match(setup, /derived_layer_outdated/u); assert.match(setup, /\.outdated-\$\(date/u);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("the derived layer is named after the archive the same way in TypeScript, Python and the setup script", () => {
  for (const [archive, derived] of [["/a/mimic-iv-3.1.zip", "/a/mimic-iv-3.1-derived.zip"], ["/a/my data.zip", "/a/my data-derived.zip"], ["/a/mimic", "/a/mimic-derived.zip"], ["/a/x.zip.zip", "/a/x.zip-derived.zip"], ["/a/X.ZIP", "/a/X.ZIP-derived.zip"]] as const) {
    assert.equal(derivedArchivePath(archive), derived);
    const shell = spawnSync("bash", ["-c", 'archive="$1"; printf %s "${archive%.zip}-derived.zip"', "_", archive], { encoding: "utf8" }).stdout;
    assert.equal(shell, derived, `setup: ${archive}`);
    if (python) {
      const result = spawnSync(python, ["-I", "-c", "import sys; sys.path.insert(0, sys.argv[1]); import mimic_archive; print(mimic_archive.derived_archive_name(sys.argv[2]))", scripts, archive], { encoding: "utf8" });
      assert.equal(result.stdout.trim(), derived.split("/").at(-1), `python: ${archive} ${result.stderr}`);
    }
  }
});

test("scripts/mimic_archive.py finds the same members and computes the same fingerprint as the TypeScript side", { skip: (skip || !python) && "unzip or python3 is not available" }, async () => {
  const layouts: SyntheticArchiveOptions[] = [{}, { prefix: "" }, { prefix: "physionet.org/files/mimiciv/3.1/", extension: ".csv", method: "deflated" }];
  for (const layout of layouts) {
    await withZip(buildZip(syntheticMimicMembers({ ...layout, extra: [{ name: "__MACOSX/mimic-iv-3.1/hosp/._patients.csv.gz", data: "x" }] })), async ({ archive }) => {
      const contract = await loadDataContract();
      const tables = contract.tables.filter(({ used_by }) => used_by.includes("derived_layer")).map(tableName).sort();
      const [members, entries] = await Promise.all([listArchiveMembers(archive), listArchiveEntries(archive)]);
      const expected = archiveFingerprint(tables.map((table) => { const [module, name] = table.split("/") as [string, string]; return { table, ...entries.get(tableMembers(members, module, name)[0]!)! }; }));
      const program = [
        "import json, sys, zipfile; sys.path.insert(0, sys.argv[1]); import mimic_archive",
        "zf = zipfile.ZipFile(sys.argv[2]); tables = mimic_archive.derived_layer_tables()",
        "print(json.dumps({'tables': tables, 'fingerprint': mimic_archive.archive_fingerprint(sys.argv[2], tables),",
        "  'members': {t['table']: mimic_archive.member(zf, t['table']) for t in mimic_archive.contract()['tables']},",
        "  'header': mimic_archive.open_table(zf, 'admissions').readline().decode().strip()}))",
      ].join("\n");
      const result = spawnSync(python!, ["-I", "-c", program, scripts, archive], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      const answer = JSON.parse(result.stdout) as { tables: string[]; fingerprint: string; members: Record<string, string>; header: string };
      assert.deepEqual(answer.tables, tables); assert.equal(answer.fingerprint, expected, JSON.stringify(layout));
      for (const table of contract.tables) assert.deepEqual([answer.members[table.table]], tableMembers(members, table.module, table.table), tableName(table));
      assert.equal(answer.header, SCHEMA_COLUMNS.get("hosp/admissions")!.join(","));
    });
  }
});

test("a member unzip writes scrambled bytes for and then fails is unreadable, not a member of the wrong format", { skip }, async () => {
  // An empty password passes traditional zip encryption's one-byte check about once in 256 members; unzip then writes scrambled bytes
  // and exits with an error. A stand-in unzip does exactly that, so the case is tested every time instead of by chance.
  const folder = await mkdtemp(join(tmpdir(), "data-check-scrambled-"));
  const path = process.env.PATH;
  try {
    await writeFile(join(folder, "unzip"), "#!/bin/sh\nprintf 'scrambled bytes, not gzip'\nexit 82\n", { mode: 0o755 });
    process.env.PATH = `${folder}:${path}`;
    assert.equal((await readMemberHead(join(folder, "any.zip"), "mimic-iv-3.1/hosp/patients.csv.gz")).kind, "unreadable");
    assert.equal((await readMemberHead(join(folder, "any.zip"), "mimic-iv-3.1/hosp/patients.csv")).kind, "unreadable");
  } finally { process.env.PATH = path; await rm(folder, { recursive: true, force: true }); }
});
