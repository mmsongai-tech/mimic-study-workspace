import { readFile } from "node:fs/promises";
import { diagnosisFingerprint } from "../clinical-data/index.js";

/** The derived layer must come from the diagnosis definitions in use; this is what the platform expects it to record. */
export const currentLayer = async (): Promise<{ fingerprint: string; items: number[] }> => {
  const read = async <T>(path: string): Promise<T> => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8")) as T;
  const pack = await read<{ mappings: Array<{ concept_id: string; sources: Array<{ kind: string; schema?: string; item_ids?: number[]; codes?: Array<{ code: string; version: number }> }> }> }>("../../../config/mappings/mimic-iv-core.json");
  const { order } = await read<{ order: string[] }>("../../../config/derived/diagnosis-order.json");
  const fingerprint = diagnosisFingerprint(order, pack.mappings.filter((entry) => entry.sources[0]?.kind === "diagnosis_code" && entry.sources[0].codes?.length).map((entry) => ({ concept_id: entry.concept_id, codes: entry.sources[0]!.codes! })));
  const items = [...new Set(pack.mappings.filter((entry) => entry.sources[0]?.schema === "mimiciv_derived").flatMap((entry) => entry.sources[0]!.item_ids ?? []))].sort((a, b) => a - b);
  return { fingerprint, items };
};
