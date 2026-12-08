import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { clinicalTime } from "../clinical-time.js";

const HOUR = 3_600_000;

test("a MIMIC timestamp keeps its clock-time differences across daylight-saving changes in every time zone", () => {
  const module = new URL("../clinical-time.ts", import.meta.url).href;
  // 2150-03-08 is a daylight-saving change in New York and 2150-03-29 in Berlin; Shanghai has none.
  const script = `import { clinicalTime as t } from ${JSON.stringify(module)}; console.log(JSON.stringify([t("2150-03-01 08:00:00"), t("2150-03-08 23:59:59.999"), t("2150-03-28 12:00:00"), t("2150-03-29 12:00:00"), t("2150-03-01"), t("2150-03-08 02:30:00")]));`;
  const runs = ["Asia/Shanghai", "America/New_York", "Europe/Berlin", "UTC"].map((TZ) => {
    const run = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "-e", script], { env: { ...process.env, TZ }, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout) as number[];
  });
  for (const run of runs) assert.deepEqual(run, runs[0]);
  assert.equal(runs[0]![3]! - runs[0]![2]!, 24 * HOUR);
});

test("date-only, minute-precision, offset and unreadable values", () => {
  assert.equal(clinicalTime("2150-01-01"), Date.UTC(2150, 0, 1));
  assert.equal(clinicalTime("2150-01-01T08:30"), Date.UTC(2150, 0, 1, 8, 30));
  assert.equal(clinicalTime("2150-01-01T08:00:00+08:00"), Date.UTC(2150, 0, 1));
  assert.ok(Number.isNaN(clinicalTime("")));
  assert.ok(Number.isNaN(clinicalTime("not a time")));
});
