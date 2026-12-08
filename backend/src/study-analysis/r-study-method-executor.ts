import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SMALL_COUNT_THRESHOLD } from "../small-counts/index.js";

export interface StudyMethodConfig {
  method_id: string;
  outcome_type: "binary" | "continuous" | "count" | "time_to_event";
  covariates: string[];
  modifier?: string;
  mediator?: string;
  predictors?: string[];
  /** A description's characteristics: each is described (proportion or mean with its 95% CI), overall and by the exposure column as grouping. */
  characteristics?: string[];
  labels?: Record<string, string>;
  /** Names of a yes/no exposure's two groups when "<label>" and "no <label>" would mislead, e.g. a cut-off: "Hemoglobin < 7" and "Hemoglobin >= 7". */
  group_labels?: { exposed: string; unexposed: string };
  /** The order in which the researcher wrote the groups ("<30", "30-60", ">60"); tables and figures follow it instead of sorting. */
  group_order?: string[];
  time_unit?: string;
  seed?: number;
  alpha?: number;
  simulations?: number;
  bootstrap?: number;
}

/**
 * The diagnostics in result.json that count patients (or rows, events or pairs of patients). They are kept exact in the file and
 * shown under the small-count rule wherever they are rendered; every other diagnostic is a statistic (a P value, a ratio, an
 * SMD). A test reads the R library and fails on a diagnostic that is in neither group, so a new count cannot be printed exactly.
 */
export const PATIENT_COUNT_DIAGNOSTICS = ["events", "matched_pairs", "treated_unmatched", "train_rows", "test_rows", "imputed_rows", "imputed_incomplete_rows", "effective_sample_size"] as const;

export interface StudyMethodEstimate { term: string; label: string; measure: string; estimate: number | null; ci_low: number | null; ci_high: number | null; p_value: number | null }
export interface StudyMethodResult {
  method_id: string;
  method_library_version: string;
  status: "completed" | "failed";
  error?: string;
  n_input: number;
  n_analysed: number;
  estimates: StudyMethodEstimate[];
  diagnostics: Record<string, unknown>;
  warnings: string[];
  tables: Record<string, Array<Record<string, unknown>>>;
  figures: Array<{ file: string; title: string; kind: string }>;
  /** Directory holding the figure files; owned by the caller. */
  output_dir: string;
}

const SCRIPT = fileURLToPath(new URL("./runtimes/r/study_methods.R", import.meta.url));

const csvCell = (value: unknown): string => {
  if (value === undefined || value === null) return "";
  const text = typeof value === "boolean" ? String(value) : String(value);
  return /[",\n\r]/u.test(text) ? `"${text.replaceAll("\"", "\"\"")}"` : text;
};

/**
 * Runs one registered method over patient-level analysis rows. The rows are written to a private temporary
 * CSV that is always deleted; only the aggregate result and figures remain in `output_dir`.
 */
export class RStudyMethodExecutor {
  /** `temp_root`: where the private input folders are made (default: the system temporary directory); tests pass their own. */
  constructor(private readonly options: { rscript_binary?: string; timeout_ms?: number; temp_root?: string } = {}) {}

  async run(rows: Array<Record<string, unknown>>, config: StudyMethodConfig, outputDir: string): Promise<StudyMethodResult> {
    const workDir = await mkdtemp(join(this.options.temp_root ?? tmpdir(), "mimic-study-method-"));
    try {
      const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
      const csv = [columns.join(","), ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(","))].join("\n");
      const dataPath = join(workDir, "analysis.csv"); const configPath = join(workDir, "config.json");
      await writeFile(dataPath, `${csv}\n`, { mode: 0o600 });
      // The R library hides small counts in its labels, warnings and tables with the same threshold as every other layer.
      await writeFile(configPath, JSON.stringify({ ...config, small_cell_threshold: SMALL_COUNT_THRESHOLD }), { mode: 0o600 });
      await new Promise<void>((resolve, reject) => {
        const child = spawn(this.options.rscript_binary ?? "Rscript", ["--vanilla", SCRIPT, dataPath, configPath, outputDir], { stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => { stderr = `${stderr}${chunk.toString("utf8")}`.slice(-2000); });
        const timer = setTimeout(() => child.kill("SIGKILL"), this.options.timeout_ms ?? 600_000);
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("close", (code, signal) => {
          clearTimeout(timer);
          if (signal) reject(new Error(`The statistical method ${config.method_id} timed out.`));
          else if (code !== 0) reject(new Error(`The statistical method ${config.method_id} exited with code ${code}: ${stderr.split("\n").filter((line) => /error/iu.test(line)).slice(-2).join(" ") || "no diagnostic"}`));
          else resolve();
        });
      });
      const parsed = JSON.parse(await readFile(join(outputDir, "result.json"), "utf8")) as Omit<StudyMethodResult, "output_dir">;
      return { ...parsed, warnings: parsed.warnings ?? [], output_dir: outputDir };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }
}
