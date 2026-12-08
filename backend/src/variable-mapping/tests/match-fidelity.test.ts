import assert from "node:assert/strict";
import test from "node:test";
import { entryCarriesRequest, uncoveredWords } from "../match-fidelity.js";

test("a qualifier the concept does not name is reported, a measurement or time word is not", () => {
  assert.deepEqual(uncoveredWords(["type 2 myocardial infarction"], ["Myocardial infarction", "heart attack"]), ["type", "2"]);
  // A unit is how a value was measured: "BMI > 30 kg/m²" is carried by a concept named for BMI 30 or more.
  assert.deepEqual(uncoveredWords(["Obesity (BMI > 30 kg/m²)"], ["Obesity (coded, including BMI 30 or more)", "BMI > 30 kg/m2"]), []);
  assert.deepEqual(uncoveredWords(["sepsis with myocardial injury"], ["Sepsis"]), ["myocardial", "injury"]);
  assert.deepEqual(uncoveredWords(["C-reactive protein to albumin ratio"], ["Albumin"]), ["c", "reactive", "protein", "ratio"]);
  assert.deepEqual(uncoveredWords(["Hemoglobin A1c"], ["Hemoglobin"]), ["a1c"]);
  assert.deepEqual(uncoveredWords(["serum albumin level"], ["Albumin"]), []);
  assert.deepEqual(uncoveredWords(["28-day mortality"], ["All-cause death", "mortality"]), []);
  assert.deepEqual(uncoveredWords(["Statin use during hospitalization"], ["Statins"]), []);
  assert.deepEqual(uncoveredWords(["hydrocortisone dose"], ["Hydrocortisone"]), []);
  assert.deepEqual(uncoveredWords(["In-hospital mortality rate"], ["In-hospital mortality"]), []);
  assert.deepEqual(uncoveredWords(["heart failure incidence"], ["Heart failure"]), []);
});

test("one of the requested forms covering the concept is enough, and Han text is not judged", () => {
  assert.deepEqual(uncoveredWords(["心衰住院", "heart failure"], ["Heart failure"]), []);
  assert.deepEqual(uncoveredWords(["心肌梗死"], ["Myocardial infarction"]), []);
});

test("a dictionary entry must carry most of what was asked", () => {
  assert.equal(entryCarriesRequest(["type 2 myocardial infarction"], "Myocardial infarction type 2"), true);
  assert.equal(entryCarriesRequest(["type 2 myocardial infarction"], "ST elevation (STEMI) myocardial infarction of anterior wall"), false);
  assert.equal(entryCarriesRequest(["acute kidney injury"], "Acute kidney failure"), true);
  assert.equal(entryCarriesRequest(["albumin infusion"], "Albumin 25%"), true);
  assert.equal(entryCarriesRequest(["anion gap"], "Calculated Total CO2"), false);
});

test("a request is judged by the researcher's words, not by a shorter label the model made of them", () => {
  assert.deepEqual(uncoveredWords(["Sepsis with myocardial injury", "Sepsis"], ["Sepsis"]), ["myocardial", "injury"]);
  assert.equal(entryCarriesRequest(["Sepsis with myocardial injury", "Sepsis"], "Sepsis, unspecified organism"), false);
  assert.deepEqual(uncoveredWords(["败血症合并心肌损伤", "sepsis"], ["Sepsis"]), [], "a Chinese request can only be judged by its English label");
});

test("the verb and the noun of one action carry each other: ventilated, ventilation, ventilating", () => {
  assert.deepEqual(uncoveredWords(["invasively ventilated"], ["Invasive mechanical ventilation"]), ["invasively"]);
  assert.deepEqual(uncoveredWords(["ventilation"], ["Mechanically ventilated patient"]), []);
  assert.deepEqual(uncoveredWords(["ventilated patients"], ["Invasive mechanical ventilation"]), []);
});

test("a name that lists several drugs does not carry one of them", async () => {
  const { qualifierGap, listedParts } = await import("../match-fidelity.js");
  assert.deepEqual(uncoveredWords(["Midazolam"], ["Other sedatives", "propofol, midazolam or lorazepam"]), ["midazolam"]);
  assert.ok(qualifierGap({ written: "Midazolam", label: "Midazolam", names: ["Other sedatives", "propofol, midazolam or lorazepam", "丙泊酚、咪达唑仑或劳拉西泮"] }));
  assert.deepEqual(uncoveredWords(["propofol, midazolam or lorazepam"], ["propofol, midazolam or lorazepam"]), [], "the whole list is carried");
  assert.equal(listedParts("obesity (coded, including BMI 30 or more)"), undefined, "a bracketed gloss is not a list");
  assert.equal(listedParts("BUN/creatinine"), undefined, "a ratio is not a list");
});

test("an adverb and its adjective are one word, and yes/no wording is not a qualifier", async () => {
  const { qualifierGap } = await import("../match-fidelity.js");
  assert.equal(qualifierGap({ written: "mechanically ventilated", label: "mechanically ventilated", names: ["Invasive mechanical ventilation", "ventilated"] }), undefined);
  assert.equal(qualifierGap({ written: "need for invasive mechanical ventilation", label: "Need for invasive mechanical ventilation", names: ["Invasive mechanical ventilation"] }), undefined);
  assert.equal(qualifierGap({ written: "是否需要有创机械通气", label: "Need for Invasive Mechanical Ventilation", names: ["Invasive mechanical ventilation", "有创机械通气"] }), undefined);
  assert.ok(qualifierGap({ written: "surgically treated fracture", label: "surgically treated fracture", names: ["Fracture"] }), "a real qualifier is still reported");
});

test("a disease adjective is covered by the disease", async () => {
  const { uncoveredWords } = await import("../match-fidelity.js");
  assert.deepEqual(uncoveredWords(["diabetic"], ["Diabetes mellitus"]), []);
  assert.deepEqual(uncoveredWords(["septic patients"], ["Sepsis"]), []);
});

test("daily and cumulative wording is not part of a drug's name", async () => {
  const { uncoveredHan } = await import("../match-fidelity.js");
  assert.deepEqual(uncoveredHan("每日镇静药物剂量", ["镇静药物", "ICU sedatives"]) ?? [], []);
});

test("anticoagulation wording is the purpose of a drug, not part of it", async () => {
  const { uncoveredHan } = await import("../match-fidelity.js");
  assert.deepEqual(uncoveredHan("肝素抗凝", ["Heparins", "肝素"]) ?? [], []);
  assert.notDeepEqual(uncoveredHan("肝素镇静药物", ["Heparins", "肝素"]), [], "a drug class name is still judged");
});
