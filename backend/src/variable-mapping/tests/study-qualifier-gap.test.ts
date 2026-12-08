import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { StudySpec } from "../../research-design/index.js";
import {
  FileVariableMappingPackRepository, mappingCandidateEvidenceDigest, SqliteVariableMappingRepository, StudyVariableMappingService, VariableMappingDiscoveryService,
  VariableMappingPackService, type MappingCandidateEvidenceReview, type MappingCandidateReviewInput, type VariableMappingAssessment, type VariableMappingCandidate, type VariableMappingRecord,
} from "../index.js";

// Synthetic records: identifiers and codes are made up; nothing here comes from MIMIC data.
const now = "2026-11-11T00:00:00.000Z";
type Kind = "diagnosis" | "medication" | "laboratory" | "intervention";
const SOURCES: Record<Kind, VariableMappingRecord["sources"][number]> = {
  diagnosis: { kind: "diagnosis_code", schema: "mimiciv_hosp", table: "diagnoses_icd", columns: ["subject_id", "hadm_id", "icd_code", "icd_version"], dictionary_table: "d_icd_diagnoses", codes: [{ code: "X01", version: 10 }] },
  medication: { kind: "medication_label", schema: "mimiciv_hosp", table: "prescriptions", columns: ["subject_id", "hadm_id", "starttime", "drug"], dictionary_table: "prescriptions_drug", value_filters: [{ column: "drug", values: ["Testdrug A"] }] },
  laboratory: { kind: "dictionary_item", schema: "mimiciv_hosp", table: "labevents", columns: ["subject_id", "hadm_id", "itemid", "charttime", "valuenum"], dictionary_table: "d_labitems", item_ids: [990001] },
  intervention: { kind: "procedure_code", schema: "mimiciv_hosp", table: "procedures_icd", columns: ["subject_id", "hadm_id", "icd_code", "icd_version"], dictionary_table: "d_icd_procedures", codes: [{ code: "X02", version: 10 }] },
};
const record = (id: string, labels: VariableMappingRecord["labels"], synonyms: string[], kind: Kind, extra: Partial<VariableMappingRecord> = {}): VariableMappingRecord => ({
  schema_version: "1.0.0", mapping_id: id, concept_id: id, mapping_version: "1", labels, synonyms, category: kind, value_type: kind === "laboratory" ? "continuous" : "binary",
  definition: { summary: labels.en, temporal_rule: "window", aggregation: kind === "laboratory" ? "mean" : "any", value_rule: "rule", missingness_rule: "missing" },
  sources: [SOURCES[kind]], status: "validated", provenance: "team_validation", evidence: {}, created_at: now, updated_at: now, ...extra,
});
const candidateOf = (mapping: VariableMappingRecord, term: string, role: VariableMappingCandidate["role"], requires: boolean): VariableMappingCandidate => ({
  candidate_id: `candidate:${mapping.mapping_id}`, requested_term: term, normalized_term: term.toLowerCase(), role, mapping: structuredClone(mapping),
  match_basis: ["database_dictionary"], confidence: requires ? "low" : "high", requires_clinician_confirmation: requires, explanation: "test",
});

/** A study variable named `concept` (the model's English label) that the researcher wrote as `written`. */
const specFor = (role: "exposure" | "outcome" | "covariate" | "population", concept: string, written: string): StudySpec => {
  const definition = { condition_id: `${role}.target`, source_text: written, kind: "concept" as const, concept, assertion: "present" as const };
  if (role === "exposure") return { schema_version: "1.0.0", intent_family: "treatment_effect", exposure_or_predictors: [{ name: concept, role: "exposure", operational_definition: `Any ${concept}.`, definition, contrast: { kind: "binary_presence" }, aggregation: "any" }] };
  if (role === "outcome") return { schema_version: "1.0.0", intent_family: "association", outcome_structure: "binary", outcome: { name: concept, role: "outcome", operational_definition: `Any ${concept}.`, definition } };
  if (role === "population") return { schema_version: "1.0.0", intent_family: "association", population: { description: written, criteria: definition } };
  return { schema_version: "1.0.0", intent_family: "association", covariates: [{ name: concept, role: "covariate", operational_definition: `${concept} at baseline.`, definition }] };
};

// One case per kind of qualifier: [role, concept (the model's label), written, the concept found, its kind, the dropped words].
const QUALIFIED: Array<[ "exposure" | "outcome" | "covariate", string, string, VariableMappingRecord["labels"], string[], Kind, string[]]> = [
  ["outcome", "Sepsis", "sepsis with myocardial injury", { en: "Sepsis", zh: "脓毒症" }, ["septicemia"], "diagnosis", ["myocardial", "injury"]],
  ["exposure", "Heparin", "subcutaneous heparin", { en: "Heparin (ATC B01AB01)", zh: "肝素" }, ["Heparin"], "medication", ["subcutaneous"]],
  ["covariate", "Sodium", "urine sodium", { en: "Sodium", zh: "血钠" }, ["serum sodium", "钠"], "laboratory", ["urine"]],
  ["covariate", "Glucose", "fasting glucose", { en: "Blood glucose", zh: "血糖" }, ["glucose"], "laboratory", ["fasting"]],
  ["exposure", "Central venous catheter", "femoral central venous catheter", { en: "Central venous catheter" }, ["central line"], "intervention", ["femoral"]],
];

/**
 * The fallback path: the search with the researcher's words is refused by the discovery's own fidelity rule, the retry with the bare model
 * label resolves (as the stored validated concept does), and the study level used to adopt it with no reason.
 */
const fallbackDiscovery = (found: VariableMappingRecord) => ({ search: async ({ term, role }: { term: string; role: VariableMappingCandidate["role"] }): Promise<VariableMappingAssessment> => term.includes(". ")
  ? { schema_version: "1.0.0", requested_term: term, status: "needs_confirmation", candidates: [candidateOf(found, term, role, true)], reason: `“${term}” was matched to “${found.labels.en}”, which does not carry: words. The matched concept is broader than, or only a part of, what was asked.` }
  : { schema_version: "1.0.0", requested_term: term, status: "resolved", candidates: [candidateOf(found, term, role, false)] } });

test("fallback path: a retry with the bare model label never resolves silently; each kind of qualifier is stated with the broader concept as default", async () => {
  for (const [role, concept, written, labels, synonyms, kind, uncovered] of QUALIFIED) {
    const found = record(`validated-${concept}`, labels, synonyms, kind);
    const service = new StudyVariableMappingService({ discovery: fallbackDiscovery(found) as never, mappings: {} as never, lifecycle: {} as never });
    for (const live of [false, true]) {
      const review = await service.assess(specFor(role, concept, written), live);
      const variable = review.variables[0]!;
      assert.equal(variable.status, "needs_confirmation", `${written} (live ${live})`);
      assert.equal(review.status, "needs_confirmation", written);
      assert.deepEqual(variable.qualifier_gap?.uncovered, uncovered, written);
      assert.equal(variable.qualifier_gap?.written, written);
      assert.equal(variable.qualifier_gap?.default_reading, "broader", "the concept passed every other check, so the broader reading is the default");
      assert.match(variable.reason ?? "", new RegExp(`does not carry: ${uncovered.join(", ")}\\. The matched`, "u"));
      assert.equal(variable.candidates[0]!.requires_clinician_confirmation, true, "the selected concept cannot execute until the reading is taken");
    }
  }
});

test("fallback path: plain terms and a Chinese term without a qualifier resolve exactly as before", async () => {
  const plain: Array<["exposure" | "outcome" | "covariate", string, string, VariableMappingRecord["labels"], string[], Kind]> = [
    ["outcome", "Sepsis", "Sepsis", { en: "Sepsis", zh: "脓毒症" }, ["septicemia"], "diagnosis"],
    ["outcome", "Sepsis", "脓毒症", { en: "Sepsis", zh: "脓毒症" }, ["septicemia"], "diagnosis"],
    ["exposure", "Heparin", "heparin use", { en: "Heparin (ATC B01AB01)", zh: "肝素" }, ["Heparin"], "medication"],
    ["exposure", "Heparin", "住院期间使用肝素", { en: "Heparin (ATC B01AB01)", zh: "肝素" }, ["Heparin"], "medication"],
    ["covariate", "Sodium", "serum sodium level", { en: "Sodium", zh: "血钠" }, ["serum sodium", "钠"], "laboratory"],
    ["covariate", "Glucose", "血糖", { en: "Blood glucose", zh: "血糖" }, ["glucose"], "laboratory"],
  ];
  for (const [role, concept, written, labels, synonyms, kind] of plain) {
    const found = record(`validated-${concept}`, labels, synonyms, kind);
    // Without a qualifier the discovery resolves the first search; nothing is retried.
    const discovery = { search: async ({ term, role: searchedRole }: { term: string; role: VariableMappingCandidate["role"] }) => ({ schema_version: "1.0.0" as const, requested_term: term, status: "resolved" as const, candidates: [candidateOf(found, term, searchedRole, false)] }) };
    const review = await new StudyVariableMappingService({ discovery: discovery as never, mappings: {} as never, lifecycle: {} as never }).assess(specFor(role, concept, written), true);
    assert.equal(review.variables[0]!.status, "resolved", written);
    assert.equal(review.variables[0]!.qualifier_gap, undefined, written);
    assert.equal(review.variables[0]!.reason, undefined, written);
    assert.equal(review.status, "ready", written);
  }
});

test("a Chinese term whose English label already dropped the qualifier is caught by the concept's Chinese names", async () => {
  const cases: Array<["outcome" | "covariate", string, string, VariableMappingRecord["labels"], string[], Kind, string[]]> = [
    ["outcome", "Sepsis", "脓毒症合并心肌损伤", { en: "Sepsis", zh: "脓毒症" }, ["septicemia", "败血症"], "diagnosis", ["心肌损伤"]],
    ["covariate", "Sodium", "尿钠", { en: "Sodium", zh: "血钠" }, ["serum sodium", "钠"], "laboratory", ["尿"]],
    ["covariate", "Glucose", "空腹血糖", { en: "Blood glucose", zh: "血糖" }, ["glucose"], "laboratory", ["空腹"]],
  ];
  for (const [role, concept, written, labels, synonyms, kind, uncovered] of cases) {
    const found = record(`validated-${concept}`, labels, synonyms, kind);
    const searched: string[] = [];
    const discovery = { search: async ({ term, role: searchedRole }: { term: string; role: VariableMappingCandidate["role"] }) => { searched.push(term); return { schema_version: "1.0.0" as const, requested_term: term, status: "resolved" as const, candidates: [candidateOf(found, term, searchedRole, false)] }; } };
    const review = await new StudyVariableMappingService({ discovery: discovery as never, mappings: {} as never, lifecycle: {} as never }).assess(specFor(role, concept, written), true);
    assert.ok(searched.every((term) => !/\p{Script=Han}/u.test(term)), "the English concept is still what is searched");
    assert.equal(review.variables[0]!.status, "needs_confirmation", written);
    assert.deepEqual(review.variables[0]!.qualifier_gap?.uncovered, uncovered, written);
    assert.equal(review.variables[0]!.qualifier_gap?.default_reading, "broader");
  }
});

/** Approves the first supplied candidate with all its evidence, as a reviewer that does not know the researcher's qualifier would. */
const approvingReviewer = { review: async (input: MappingCandidateReviewInput): Promise<MappingCandidateEvidenceReview> => ({
  schema_version: "1.0.0", requested_term: input.requested_term, decision: "approved", selected_candidate_id: input.candidates[0]!.candidate_id,
  selected_evidence_keys: input.candidates[0]!.dictionary_entries.map(({ evidence_key }) => evidence_key), ranked_candidate_ids: [input.candidates[0]!.candidate_id], reason_codes: ["DIRECT_LABEL_MATCH"],
  explanation: "The labels name the concept.", review_id: "mapping-review:test", reviewer_kind: "openai_compatible_model", provider: "openai_compatible", model: "test-model",
  prompt: { id: "mapping-evidence-review", version: "1.0.0" }, reviewed_at: now, authorization_basis: "runtime_configured_automated_review", clinical_confirmation: false, evidence_sha256: mappingCandidateEvidenceDigest(input),
}) };
/** A candidate a live dictionary search built: it records the phrase it was searched with as a synonym, and its entries are the evidence. */
const liveCandidate = (searched: string, label: string, kind: Kind, entries: string[]): VariableMappingRecord => {
  const dictionary = SOURCES[kind].dictionary_table!;
  const identifiers = entries.map((_, index) => kind === "laboratory" ? String(990001 + index) : kind === "medication" ? entries[index]! : `X${String(index + 10)}`);
  const source = kind === "laboratory" ? { ...SOURCES[kind], item_ids: identifiers.map(Number) } : kind === "medication" ? { ...SOURCES[kind], value_filters: [{ column: "drug", values: identifiers }] } : { ...SOURCES[kind], codes: identifiers.map((code) => ({ code, version: 10 as const })) };
  return record(`live-${searched}`, { en: label }, [searched], kind, { status: "database_verified", provenance: "realtime_discovery", sources: [source],
    evidence: { dictionary_entries: entries.map((entryLabel, index) => ({ evidence_key: `${dictionary}:${identifiers[index]}`, dictionary, identifier: identifiers[index]!, label: entryLabel, ...(kind === "diagnosis" || kind === "intervention" ? { code_version: 10 as const } : {}) })) } });
};
const reviewerDiscovery = (found: VariableMappingRecord, reason?: string) => ({ search: async ({ term, role }: { term: string; role: VariableMappingCandidate["role"] }): Promise<VariableMappingAssessment> =>
  ({ schema_version: "1.0.0", requested_term: term, status: "needs_confirmation", candidates: [candidateOf(found, term, role, true)], ...(reason ? { reason } : {}) }) });

test("reviewer path: a partial match the automated review approves is not resolved; it keeps a stated, default broader reading", async () => {
  const live: Array<["exposure" | "outcome" | "covariate", string, string, VariableMappingRecord, string[]]> = [
    ["outcome", "Sepsis", "sepsis with myocardial injury", liveCandidate("sepsis", "Diagnosis code set matching “sepsis”", "diagnosis", ["Sepsis, unspecified organism"]), ["myocardial", "injury"]],
    ["exposure", "Heparin", "subcutaneous heparin", liveCandidate("heparin", "Medication labels matching “heparin”", "medication", ["Heparin", "Heparin Sodium"]), ["subcutaneous"]],
    // A single dictionary item found by the search with the researcher's words keeps those words as its synonym: they are not evidence.
    ["covariate", "Sodium", "urine sodium", liveCandidate("Sodium. urine sodium", "Sodium", "laboratory", ["Sodium"]), ["urine"]],
    ["covariate", "Glucose", "fasting glucose", liveCandidate("Glucose. fasting glucose", "Glucose", "laboratory", ["Glucose"]), ["fasting"]],
    ["exposure", "Central venous catheter", "femoral central venous catheter", liveCandidate("central venous catheter", "Procedure code set matching “central venous catheter”", "intervention", ["Insertion of central venous catheter"]), ["femoral"]],
  ];
  for (const [role, concept, written, found, uncovered] of live) {
    const service = new StudyVariableMappingService({ discovery: reviewerDiscovery(found) as never, mappings: { save: async () => true } as never, lifecycle: {} as never, candidateReviewer: approvingReviewer });
    const review = await service.assess(specFor(role, concept, written), true);
    const variable = review.variables[0]!;
    assert.equal(variable.candidate_review?.decision, "approved", written);
    assert.equal(variable.candidates[0]!.mapping.status, "model_reviewed", "the approved subset is still the one that would run");
    assert.equal(variable.status, "needs_confirmation", written);
    assert.deepEqual(variable.qualifier_gap?.uncovered, uncovered, written);
    assert.equal(variable.qualifier_gap?.default_reading, "broader", written);
    assert.match(variable.reason ?? "", /does not carry:/u);
  }
});

test("reviewer path: an approved candidate whose dictionary entries carry the whole term, or a plain term, resolves as before", async () => {
  const carried = liveCandidate("Sodium. urine sodium", "Sodium, Urine", "laboratory", ["Sodium, Urine"]);
  const plain = liveCandidate("Sodium. sodium", "Sodium", "laboratory", ["Sodium"]);
  for (const [written, found] of [["urine sodium", carried], ["sodium", plain]] as const) {
    const service = new StudyVariableMappingService({ discovery: reviewerDiscovery(found) as never, mappings: { save: async () => true } as never, lifecycle: {} as never, candidateReviewer: approvingReviewer });
    const review = await service.assess(specFor("covariate", "Sodium", written), true);
    assert.equal(review.variables[0]!.status, "resolved", written);
    assert.equal(review.variables[0]!.qualifier_gap, undefined, written);
  }
});

test("the review's probe on the core pack: concept “Sepsis” written as “sepsis with myocardial injury” is stated, plain terms resolve as before", async () => {
  const directory = await mkdtemp(join(tmpdir(), "study-qualifier-gap-"));
  const mappings = new SqliteVariableMappingRepository(join(directory, "mappings.sqlite"));
  try {
    await new VariableMappingPackService({ pack: new FileVariableMappingPackRepository(new URL("../../../../config/mappings/mimic-iv-core.json", import.meta.url)), mappings }).seed();
    const service = new StudyVariableMappingService({ discovery: new VariableMappingDiscoveryService({ mappings }), mappings, lifecycle: {} as never });
    const probe = await service.assess(specFor("population", "Sepsis", "sepsis with myocardial injury"));
    assert.equal(probe.variables[0]!.status, "needs_confirmation", "the study level no longer adopts the bare label");
    assert.deepEqual(probe.variables[0]!.qualifier_gap, { written: "sepsis with myocardial injury", uncovered: ["myocardial", "injury"], concept: "Sepsis", basis: ["words"], default_reading: "broader" });
    const chinese = await service.assess(specFor("population", "Sepsis", "脓毒症合并心肌损伤"));
    assert.deepEqual(chinese.variables[0]!.qualifier_gap?.uncovered, ["心肌损伤"]);
    const plain: Array<["population" | "covariate" | "outcome", string, string]> = [
      ["population", "Sepsis", "sepsis"], ["population", "Sepsis", "脓毒症"], ["population", "Sepsis", "ICU脓毒症患者"], ["covariate", "Lactate", "serum lactate level"], ["covariate", "Lactate", "血清乳酸"],
      ["population", "Diabetes mellitus", "type 2 diabetes"], ["covariate", "Creatinine", "肌酐"], ["outcome", "In-hospital mortality", "in-hospital mortality"],
    ];
    for (const [role, concept, written] of plain) {
      const review = await service.assess(specFor(role, concept, written));
      assert.equal(review.variables[0]!.status, "resolved", `${written}: ${review.variables[0]!.reason ?? ""}`);
      assert.equal(review.variables[0]!.qualifier_gap, undefined, written);
    }
  } finally { mappings.close(); await rm(directory, { recursive: true, force: true }); }
});
