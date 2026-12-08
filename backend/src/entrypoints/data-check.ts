import { BUILD_USES, type BuildUse, type DataCheckReport } from "../clinical-data/index.js";
import { archiveDataCheck, archiveProblem, dataCheckText } from "../question-workspace/index.js";
import { currentLayer } from "./derived-layer-expected.js";

// The data check of a MIMIC-IV zip (docs/DATA_REQUIREMENTS.md): the tables and columns the platform reads, the layout, the version
// and the derived layer. It reads the zip's directory and the header line of each table, never a data row.
//
//   node --import tsx backend/src/entrypoints/data-check.ts --archive PATH [--step install|start] [--builds derived_layer,dictionary_index] [--terminal]
//
// --builds names the install builds that will run (setup passes them from BUILD_DERIVED and BUILD_INDEX when the derived layer or
// the dictionary index is not built yet): a table only those builds read is then needed.
// scripts/archive-check.sh runs it for scripts/setup-new-machine.sh (--step install) and scripts/start-workspace.sh (--step start)
// and reads its lines: "finding<TAB>block|warn<TAB>code<TAB>Chinese<TAB>English" for each finding, then "result<TAB>ok|warn|block".
// --terminal prints the findings as start-workspace.sh does instead ([停止]/[Stopped], [注意]/[Note]). Exit status: 0 when the
// workspace can use the archive (ok or warn), 1 when it cannot (block), 2 for a usage error.

const argument = (name: string): string | undefined => { const index = process.argv.indexOf(name); return index >= 0 ? process.argv[index + 1] : undefined; };
const field = (text: string): string => text.replace(/[\t\r\n]+/gu, " ");

const main = async (): Promise<number> => {
  const archive = argument("--archive");
  const step = argument("--step") ?? "start";
  if (step !== "install" && step !== "start") { process.stderr.write("--step must be install or start.\n"); return 2; }
  const builds = (argument("--builds") ?? "").split(",").filter(Boolean);
  if (!builds.every((use): use is BuildUse => (BUILD_USES as readonly string[]).includes(use))) { process.stderr.write(`--builds takes ${BUILD_USES.join(", ")}, separated by commas.\n`); return 2; }
  const terminal = process.argv.includes("--terminal");
  // The path itself first (not set, not found, a folder): the same messages as scripts/archive-check.sh.
  const problem = await archiveProblem(archive, step);
  const report: DataCheckReport = problem ? { verdict: "block", findings: [{ level: "block", code: "archive_path", ...problem }] } : await archiveDataCheck(archive!, step, builds, (await currentLayer()).fingerprint);
  if (terminal) process.stdout.write(dataCheckText(report));
  else process.stdout.write(`${report.findings.map(({ level, code, zh, en }) => `finding\t${level}\t${code}\t${field(zh)}\t${field(en)}\n`).join("")}result\t${report.verdict}\n`);
  return report.verdict === "block" ? 1 : 0;
};

main().then((code) => { process.exitCode = code; }, (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});
