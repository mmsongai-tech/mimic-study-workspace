import { createHash } from "node:crypto";
import { formatCount } from "../small-counts/index.js";
import { contentWords } from "../variable-mapping/index.js";
import type { ProposedDefinition } from "../variable-definitions/index.js";
import type { ClarifyPolicy } from "./clarification-options.js";

/**
 * A mapping that carries only part of what the question says ("heparin" for "prophylactic heparin", "stroke" for "acute ischemic
 * stroke") never resolves silently. The researcher is offered up to three ways on: a narrower definition drafted from the dictionary,
 * the broader concept with the dropped words stated, or stopping. When the broader concept passed every other check of the mapping,
 * it is the default reading: the plan is prepared with it and says so, and the researcher can still choose another way. A batch test
 * may choose, and the run records the choice and who made it.
 */
export interface MappingOption {
  option_id: "define" | "broader" | "stop";
  label: { en: string; zh: string };
  /** `define`: the definition drafted from the dictionary, and what it covers in the archive. */
  proposal?: ProposedDefinition;
}
/** Who chose: the researcher, a batch-test policy, or the default reading taken when nobody chose. */
export type MappingChoiceBy = "user" | "automatic_first" | "automatic_random" | "default";
export interface MappingClarificationRecord {
  plan_id: string; frame_id: string; role: string;
  /** The variable as the plan names it (the key the researcher's choice is stored under, see acceptKey). */
  term: string;
  /** The researcher's own words for it, when they differ from `term` (a Chinese phrase, or a phrase the model's label shortened). */
  written?: string;
  /** The concept the term resolved to, and the words of the term it does not carry. */
  candidate?: string; uncovered: string[];
  options: MappingOption[];
  /** The reading taken when nobody chooses: the broader concept, offered only when it passed every other check. */
  default_option?: "broader";
  chosen?: { option_id: MappingOption["option_id"]; by: MappingChoiceBy };
}

/** The qualifier gap the mapping recorded for a variable (variable-mapping StudyQualifierGap). */
export interface MappingQualifierGap { written: string; concept: string; uncovered: string[]; default_reading?: "broader" }
export interface MappingVariableSummary { role: string; requested_term: string; status: string; candidates: Array<{ label: string }>; reason?: string; qualifier_gap?: MappingQualifierGap | undefined }
export interface FidelityStop { role: string; term: string; written?: string; candidate?: string; uncovered: string[]; default_option?: "broader" }

export const acceptKey = (role: string, term: string): string => `${role}|${term.toLowerCase()}`;

/**
 * The variables that stopped a plan because no concept carries every word of the request: the concept found carries only part of it,
 * or nothing was found at all (then every content word is uncovered and only a definition drafted from the dictionary can help).
 * A gap the mapping recorded is taken as recorded; an older result is read from its reason.
 */
export const fidelityStops = (mapping: MappingVariableSummary[], includeResolved = false): FidelityStop[] =>
  mapping.filter((variable) => (variable.status === "needs_confirmation" || includeResolved && variable.status === "resolved") && (variable.qualifier_gap || /does not carry:/u.test(variable.reason ?? "")) || variable.status === "unmapped" && variable.role !== "index_time").map((variable) => {
    if (variable.status === "unmapped") return { role: variable.role, term: variable.requested_term, uncovered: contentWords(variable.requested_term) };
    const gap = variable.qualifier_gap;
    if (gap) return { role: variable.role, term: variable.requested_term, ...(gap.written !== variable.requested_term ? { written: gap.written } : {}), candidate: gap.concept, uncovered: gap.uncovered, ...(gap.default_reading ? { default_option: gap.default_reading } : {}) };
    const listed = /does not carry: (.+?)\. The matched/u.exec(variable.reason ?? "")?.[1] ?? "";
    const candidate = variable.candidates[0]?.label;
    return { role: variable.role, term: variable.requested_term, ...(candidate ? { candidate } : {}), uncovered: [...new Set(listed.split(",").map((word) => word.trim()).filter(Boolean))] };
  });

/** The broader concept is offered only when it is a generalisation of the term (every word of its name is in the term), not a different thing. */
const isGeneralisation = (candidate: string | undefined, term: string): boolean => {
  if (!candidate) return false;
  const have = new Set(contentWords(term)); const words = contentWords(candidate.replace(/\s*\([^)]*\)/gu, " "));
  return words.length > 0 && words.every((word) => have.has(word));
};
const HAN = /\p{Script=Han}/u;
/** The uncovered words as one phrase: Chinese segments joined with 、, English words with spaces. */
const missingWords = (uncovered: readonly string[]): string => uncovered.join(uncovered.some((word) => HAN.test(word)) ? "、" : " ");
const askedAs = (record: Pick<MappingClarificationRecord, "term" | "written">): string => record.written ?? record.term;

export const mappingOptions = async (stop: FidelityStop, propose: (term: string, role: string) => Promise<ProposedDefinition | undefined>): Promise<MappingOption[]> => {
  const options: MappingOption[] = [];
  // A narrower definition is drafted for what the researcher wrote, qualifier included, not for the concept the model shortened it to.
  const asked = askedAs(stop);
  const proposal = await propose(asked, stop.role);
  if (proposal) options.push({ option_id: "define", proposal, label: {
    en: `Define “${asked}” as ${proposal.facts.codes} dictionary entr${proposal.facts.codes === 1 ? "y" : "ies"} that carry it (${formatCount(proposal.facts.admissions)} admissions); drafted from the dictionary, not reviewed`,
    zh: `把“${asked}”定义为字典中包含它的 ${proposal.facts.codes} 个条目（${formatCount(proposal.facts.admissions)} 次住院）；由字典检索草拟，未经审核` } });
  if (isGeneralisation(stop.candidate, stop.term)) options.push({ option_id: "broader", label: {
    en: `Use the broader “${stop.candidate}” and state that “${missingWords(stop.uncovered)}” is not applied`,
    zh: `使用更宽的“${stop.candidate}”，并写明“${missingWords(stop.uncovered)}”没有被应用` } });
  options.push({ option_id: "stop", label: { en: "Stop here and rephrase the question", zh: "到此为止，换一种问法" } });
  return options;
};

/** The option a policy takes (never “stop”); undefined when the policy is `ask` or nothing but “stop” is on offer. */
export const chooseMappingOption = (policy: ClarifyPolicy, question: string, record: Pick<MappingClarificationRecord, "plan_id" | "term" | "options">): MappingOption["option_id"] | undefined => {
  if (policy === "ask") return undefined;
  const usable = record.options.filter(({ option_id }) => option_id !== "stop");
  if (!usable.length) return undefined;
  if (policy === "first") return usable[0]!.option_id;
  // A definition drafted from the dictionary always comes before the broader concept, which changes the question when the dropped word matters (“before CRRT”, “albumin-corrected”).
  if (usable[0]!.option_id === "define") return "define";
  return usable[createHash("sha256").update(`${question}\n${record.plan_id}\n${record.term}`).digest().readUInt32BE(0) % usable.length]!.option_id;
};

/** The reading taken when nobody chose: offered by the mapping and still among the options. */
export const defaultMappingOption = (record: Pick<MappingClarificationRecord, "default_option" | "options">): "broader" | undefined =>
  record.default_option && record.options.some(({ option_id }) => option_id === record.default_option) ? record.default_option : undefined;

const CHOSEN_BY: Record<MappingChoiceBy, { zh: string; en: string }> = {
  default: { zh: "（默认读法）", en: " (default reading)" },
  user: { zh: "（研究者选择）", en: " (chosen by the researcher)" },
  automatic_first: { zh: "（测试运行自动选择）", en: " (chosen automatically for a test run)" },
  automatic_random: { zh: "（测试运行自动选择）", en: " (chosen automatically for a test run)" },
};

/**
 * The statement a plan carries for a variable read as the broader concept. Chinese first, then English, in one sentence pair, so the plan
 * page shows both and each report shows its own language (study-report chinese-rendering bilingualParts).
 */
export const broaderAssumption = (record: Pick<MappingClarificationRecord, "term" | "written" | "candidate" | "uncovered" | "chosen">): string => {
  const asked = askedAs(record); const missing = missingWords(record.uncovered); const by = CHOSEN_BY[record.chosen?.by ?? "user"];
  return `「${asked}」没有找到包含「${missing}」的编码，按更宽的「${record.candidate}」分析，结果描述的是更宽的范围${by.zh}。 No code carries “${missing}” of “${asked}”; analysed as the broader “${record.candidate}”, so the result describes the broader group${by.en}.`;
};
export const defineAssumption = (record: Pick<MappingClarificationRecord, "term" | "written" | "chosen">, proposal: ProposedDefinition): string => {
  const asked = askedAs(record); const by = CHOSEN_BY[record.chosen?.by ?? "user"];
  return `「${asked}」按平台从字典草拟的定义分析：${proposal.facts.codes} 个条目（${formatCount(proposal.facts.admissions)} 次住院），未经临床医生审核${by.zh}。 “${asked}” is defined as ${proposal.facts.codes} dictionary entries that carry it (${formatCount(proposal.facts.admissions)} admissions), drafted by the platform and not reviewed by a clinician${by.en}.`;
};

/** The statement for a record whose choice changes what is analysed (the broader concept or a drafted definition); undefined otherwise. */
export const mappingStatement = (record: MappingClarificationRecord): string | undefined => {
  if (record.chosen?.option_id === "broader") return broaderAssumption(record);
  const defined = record.options.find(({ option_id }) => option_id === "define")?.proposal;
  return record.chosen?.option_id === "define" && defined ? defineAssumption(record, defined) : undefined;
};
