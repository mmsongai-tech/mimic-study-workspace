// Writes config/mappings/mimic-iv-core.versions.json: each built-in entry's mapping_version and the digest of what it controls.
// Run after raising the version of an edited entry (npm run mappings:lock). The pack test fails when an entry's content changes
// while its version stays the same, because an installed store keeps the old copy of an entry whose version did not change.
import { readFile, writeFile } from "node:fs/promises";
import { seedContentDigest, type VariableMappingRecord } from "../variable-mapping/index.js";

const packUrl = new URL("../../../config/mappings/mimic-iv-core.json", import.meta.url);
const lockUrl = new URL("../../../config/mappings/mimic-iv-core.versions.json", import.meta.url);
const pack = JSON.parse(await readFile(packUrl, "utf8")) as { mappings: VariableMappingRecord[] };
const previous = JSON.parse(await readFile(lockUrl, "utf8").catch(() => "{}")) as Record<string, { mapping_version: string; content_sha256: string }>;
const lock: Record<string, { mapping_version: string; content_sha256: string }> = {};
const unraised: string[] = [];
for (const mapping of [...pack.mappings].sort((left, right) => left.mapping_id.localeCompare(right.mapping_id))) {
  const digest = seedContentDigest(mapping);
  const before = previous[mapping.mapping_id];
  if (before && before.mapping_version === mapping.mapping_version && before.content_sha256 !== digest) unraised.push(mapping.mapping_id);
  lock[mapping.mapping_id] = { mapping_version: mapping.mapping_version, content_sha256: digest };
}
if (unraised.length) {
  process.stderr.write(`Changed without a raised mapping_version (raise it first): ${unraised.join(", ")}\n`);
  process.exit(1);
}
await writeFile(lockUrl, `${JSON.stringify(lock, null, 1)}\n`, "utf8");
process.stdout.write(`Locked ${Object.keys(lock).length} entries.\n`);
