import assert from "node:assert/strict";
import test from "node:test";
import { qualifierGap, uncoveredHan } from "../match-fidelity.js";

// Names as the core pack and the drug catalogue give them (labels, curated synonyms, Chinese names).
const SEPSIS = ["Sepsis", "septicemia", "sepsis syndrome", "severe sepsis", "败血症", "脓毒血症", "感染性脓毒症", "脓毒症"];
const SODIUM = ["Sodium", "serum sodium", "钠", "血钠"];
const GLUCOSE = ["Blood glucose", "glucose", "serum glucose", "血糖"];
const HEPARIN = ["Heparin (ATC B01AB01)", "Heparin", "肝素"];
const CVC = ["Central venous catheter", "central line", "中心静脉置管"];
const LACTATE = ["Lactate", "lactic acid", "blood lactate", "serum lactate", "血乳酸", "乳酸"];

test("each kind of qualifier the concept does not carry is reported in the researcher's own words, with the broader concept named", () => {
  const cases: Array<[string, string, string[], string[], string]> = [
    // [written, model label, concept names, uncovered, concept]
    ["sepsis with myocardial injury", "Sepsis", SEPSIS, ["myocardial", "injury"], "Sepsis"], // a disease with a complication
    ["subcutaneous heparin", "Heparin", HEPARIN, ["subcutaneous"], "Heparin"], // a drug with a route
    ["urine sodium", "Sodium", SODIUM, ["urine"], "Sodium"], // a laboratory value with a specimen
    ["fasting glucose", "Glucose", GLUCOSE, ["fasting"], "Blood glucose"], // a laboratory value with a timing
    ["femoral central venous catheter", "Central venous catheter", CVC, ["femoral"], "Central venous catheter"], // a procedure with a site
  ];
  for (const [written, label, names, uncovered, concept] of cases) {
    const gap = qualifierGap({ written, label, names });
    assert.deepEqual(gap?.uncovered, uncovered, written);
    assert.equal(gap?.concept, concept, written);
    assert.deepEqual(gap?.basis, ["words"], written);
  }
});

test("a Chinese term is judged against the concept's Chinese names, whatever the model's English label kept", () => {
  const cases: Array<[string, string, string[], string[]]> = [
    ["脓毒症合并心肌损伤", "Sepsis", SEPSIS, ["心肌损伤"]],
    ["皮下注射肝素", "Heparin", HEPARIN, ["皮下"]],
    ["尿钠", "Sodium", SODIUM, ["尿"]],
    ["空腹血糖", "Glucose", GLUCOSE, ["空腹"]],
    ["股静脉中心静脉置管", "Central venous catheter", CVC, ["股静脉"]],
  ];
  for (const [written, label, names, uncovered] of cases) {
    const gap = qualifierGap({ written, label, names });
    assert.deepEqual(gap?.uncovered, uncovered, written);
    assert.ok(gap?.basis.includes("chinese_names"), written);
  }
  // The model's label carried the qualifier: the English words say what the concept leaves out.
  assert.deepEqual(qualifierGap({ written: "脓毒症合并心肌损伤", label: "Sepsis with myocardial injury", names: ["Diagnosis code set matching “sepsis”", "sepsis"] })?.uncovered, ["myocardial", "injury"]);
});

test("a Chinese phrase joined by a connective is reported when the concept has no Chinese name and the model's label is one word", () => {
  const live = ["Diagnosis code set matching “Sepsis”", "Sepsis", "Sepsis, unspecified organism"];
  assert.deepEqual(qualifierGap({ written: "脓毒症合并心肌损伤", label: "Sepsis", names: live }), { uncovered: ["心肌损伤"], concept: "Sepsis", basis: ["chinese_structure"] });
  assert.deepEqual(qualifierGap({ written: "脓毒症所致心肌病", label: "Cardiomyopathy", names: ["Cardiomyopathy"] })?.uncovered, ["脓毒症"], "A所致B: the cause is the qualifier");
  // A two-word label may carry both parts, so the structure alone does not report it.
  assert.equal(qualifierGap({ written: "脓毒症合并心肌损伤", label: "Septic cardiomyopathy", names: ["Septic cardiomyopathy"] }), undefined);
});

test("plain terms, and words the study frame carries separately, are not reported", () => {
  const plain: Array<[string, string, string[]]> = [
    ["sepsis", "Sepsis", SEPSIS], ["Sepsis", "Sepsis", SEPSIS], ["serum lactate level", "Lactate", LACTATE], ["lactate", "Lactate", LACTATE],
    ["heparin use", "Heparin", HEPARIN], ["type 2 diabetes", "Diabetes mellitus", ["Diabetes mellitus", "diabetes", "type 2 diabetes", "糖尿病"]],
    ["28-day mortality", "All-cause death", ["All-cause death", "mortality", "全因死亡"]],
    ["脓毒症", "Sepsis", SEPSIS], ["血清乳酸水平", "Lactate", LACTATE], ["住院期间使用肝素", "Heparin", HEPARIN], ["ICU脓毒症患者", "Sepsis", SEPSIS], ["血乳酸", "Lactate", LACTATE],
  ];
  for (const [written, label, names] of plain) assert.equal(qualifierGap({ written, label, names }), undefined, written);
});

test("a Chinese term with no Chinese name to compare and no connective cannot be judged word by word", () => {
  // Known limit: the English label is the only handle; when the model left the route out ("静脉铁剂" read as "Iron") nothing shows it.
  assert.equal(uncoveredHan("静脉铁剂", ["Iron (ATC B03A)", "Iron"]), undefined);
  assert.equal(qualifierGap({ written: "静脉铁剂", label: "Iron", names: ["Iron (ATC B03A)", "Iron"] }), undefined);
  // With the label that kept the route, the English words report it.
  assert.deepEqual(qualifierGap({ written: "静脉铁剂", label: "Intravenous iron", names: ["Iron (ATC B03A)", "Iron"] })?.uncovered, ["Intravenous"]);
});

test("a rate word only says how the outcome is summarised; a disease word left over is still a gap", () => {
  const mortality = ["In-hospital mortality", "院内死亡", "住院死亡"];
  for (const written of ["院内死亡率", "院内死亡比例", "in-hospital mortality rate", "proportion of in-hospital mortality"]) assert.equal(qualifierGap({ written, label: "In-hospital mortality", names: mortality }), undefined, written);
  const any = ["Readmission within 365 days", "365天内再入院", "再入院"];
  assert.deepEqual(qualifierGap({ written: "心衰再入院", label: "Readmission within 365 days", names: any })?.uncovered, ["心衰"], "the disease of a readmission is never dropped silently");
});
