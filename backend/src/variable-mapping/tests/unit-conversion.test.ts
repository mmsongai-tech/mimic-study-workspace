import assert from "node:assert/strict";
import test from "node:test";
import { conversionNote, cutOffConversion, normalizeUnit } from "../unit-conversion.js";

const converted = (subject: { concept_id?: string; label: string }, values: number[], unit?: string): number[] | string => {
  const result = cutOffConversion(subject, values, unit);
  return result.status === "converted" ? values.map(result.convert) : result.status;
};

test("units are spelled one way", () => {
  assert.equal(normalizeUnit("μmol/L"), "umol/l");
  assert.equal(normalizeUnit("× 10^9/L"), "10^9/l");
  assert.equal(normalizeUnit("10⁹/L"), "10^9/l");
  assert.equal(normalizeUnit("℃"), "°c");
});

test("a cut-off in an SI unit is converted to the unit MIMIC-IV records", () => {
  assert.deepEqual(converted({ label: "Magnesium" }, [0.7], "mmol/L"), [1.702]);
  assert.deepEqual(converted({ concept_id: "creatinine", label: "Creatinine" }, [177], "μmol/L"), [2.002]);
  assert.deepEqual(converted({ label: "Glucose" }, [11.1], "mmol/L"), [200]);
  assert.deepEqual(converted({ label: "Hemoglobin" }, [70], "g/L"), [7]);
  assert.deepEqual(converted({ label: "Temperature" }, [100.4], "°F"), [38]);
});

test("the same unit, an equivalent spelling, or an analyte outside the table stays as written", () => {
  assert.equal(converted({ label: "Potassium" }, [3.5, 5], "mmol/L"), "as_written");
  assert.equal(converted({ label: "Platelet count" }, [100, 150], "×10^9/L"), "as_written");
  assert.equal(converted({ label: "Lactate" }, [2], "mmol/L"), "as_written");
  assert.equal(converted({ label: "ICU length of stay" }, [3], "day"), "as_written");
  assert.equal(converted({ label: "BUN to creatinine ratio" }, [20], "mmol/L"), "as_written", "a ratio is not its parts");
});

test("a number without a unit is converted only when implausible in MIMIC's unit and one known unit fits", () => {
  assert.equal(converted({ label: "Creatinine" }, [1.5]), "as_written");
  assert.deepEqual(converted({ label: "Eosinophil count" }, [300]), [0.3], "300 cells/µL is 0.3 K/µL");
  assert.deepEqual(converted({ label: "Hemoglobin" }, [70]), [7], "70 is g/L");
  assert.equal(converted({ label: "Sodium" }, [13]), "problem", "nothing makes it plausible");
});

test("a unit that cannot be converted stops with the reason", () => {
  const result = cutOffConversion({ label: "Magnesium" }, [0.7], "mg/L");
  assert.equal(result.status, "problem");
  assert.ok(result.status === "problem" && result.note.en.includes("mg/dL") && result.note.zh.includes("无法换算"));
});

test("the plan states what was converted", () => {
  const result = cutOffConversion({ label: "Magnesium" }, [0.7], "mmol/L");
  assert.ok(result.status === "converted");
  const note = conversionNote({ label: "Magnesium" }, result, [0.7]);
  assert.match(note.en, /0\.7 → 1\.702/u); assert.match(note.zh, /mg\/dL/u);
});

test("ionized calcium, troponin, fibrinogen and D-dimer use their own units", () => {
  assert.equal(converted({ label: "Ionized calcium" }, [1.1], "mmol/L"), "as_written", "ionized calcium is not total calcium");
  assert.deepEqual(converted({ label: "Total calcium" }, [2.1], "mmol/L"), [8.417]);
  assert.deepEqual(converted({ label: "Troponin T" }, [14], "ng/L"), [0.014]);
  assert.deepEqual(converted({ label: "Fibrinogen" }, [2], "g/L"), [200]);
  assert.deepEqual(converted({ label: "D-dimer" }, [0.5], "mg/L"), [500]);
});
