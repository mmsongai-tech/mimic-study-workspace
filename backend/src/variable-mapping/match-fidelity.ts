/**
 * Fidelity of a match: does the chosen concept carry everything the requested term says?
 *
 * Matching by containment is generous in one direction by design ("serum albumin" finds Albumin). Its danger is the other
 * direction: a request with a qualifier the concept does not carry ("type 2 myocardial infarction", "HbA1c", "CRP to albumin ratio",
 * "sepsis with myocardial injury") still contains the concept's name, so the concept looks like a match and the qualifier is dropped
 * without any message. A word of the request that the concept's names do not carry is therefore reported, and the mapping then needs
 * confirmation instead of resolving.
 *
 * Only a short closed list of words is ignored: grammar words, words that say how a thing was measured or given ("use", "level",
 * "serum"), and time words that the study frame carries separately. The list does not grow with failures; a word outside it is a
 * qualifier until a concept names it.
 */
const GRAMMAR = ["a", "an", "the", "of", "in", "on", "at", "to", "for", "by", "with", "and", "or", "as", "than", "among", "from", "per", "between"];
// "prolonged ventilation" asks for the ventilation duration (analysed as a duration unless a cut-off is written).
const MEASUREMENT = ["prolonged", "longer", "use", "used", "using", "usage", "therapy", "treatment", "treated", "administration", "administered", "exposure", "supplementation", "level", "value", "measurement", "measured", "concentration", "count", "test", "result", "infusion", "injection", "need", "needed", "needing", "requirement", "required", "requiring", "whether", "receipt", "received", "receiving", "receptor", "dose", "dosage", "rate", "risk", "incidence", "proportion", "percentage", "probability", "occurrence", "total", "any", "patient", "patients", "serum", "plasma", "blood", "arterial", "venous", "whole"];
const TIME = ["day", "hour", "week", "month", "year", "first", "within", "before", "during", "after", "prior", "hospitalization", "hospitalisation", "hospital", "icu", "stay", "admission", "baseline", "early", "late", "long", "short", "term"];
// Plural "s", and the verb and noun forms of the same action ("ventilated", "ventilation", "ventilating" all read as "ventilat").
// A disease adjective is the disease ("diabetic and non-diabetic patients" asks about diabetes).
const NOUN_OF: Record<string, string> = { diabetic: "diabetes", septic: "sepsis", hypertensive: "hypertension", hypotensive: "hypotension", obese: "obesity", anemic: "anemia", anaemic: "anaemia", cirrhotic: "cirrhosis", asthmatic: "asthma", hypoxic: "hypoxia", hypoxemic: "hypoxemia", uremic: "uremia", ischemic: "ischemia", ischaemic: "ischaemia" };
const stem = (input: string): string => {
  const word = NOUN_OF[input] ?? input;
  const plural = word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
  // An adverb of an adjective is the same word ("mechanically ventilated" is "mechanical ventilation").
  if (/ically$/u.test(plural) && plural.length > 7) return plural.slice(0, -2);
  return /(?:ated|ating)$/u.test(plural) && plural.length > 6 ? plural.replace(/(?:ed|ing)$/u, "") : /ation$/u.test(plural) && plural.length > 7 ? plural.slice(0, -3) : plural;
};
// Units say how a value was measured, not what was asked ("BMI > 30 kg/m2" asks for BMI above 30).
const UNITS = ["kg", "m2", "g", "mg", "dl", "l", "ml", "min", "mmol", "umol", "μmol", "mmhg", "mm", "hg", "bpm", "cm", "meq", "iu", "mcg", "μg", "ng"];
const IGNORED = new Set([...GRAMMAR, ...MEASUREMENT, ...TIME, ...UNITS].map(stem));

const HORIZON = /\d+\s*-?\s*(?:day|hour|week|month|year)s?/gu;
const words = (text: string): string[] => text.normalize("NFKC").toLocaleLowerCase("en-US").replaceAll(HORIZON, " ").split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem);

/**
 * A name that lists alternatives ("propofol, midazolam or lorazepam", "丙泊酚、咪达唑仑或劳拉西泮") names a group, not each member: the
 * parts of such a name, or undefined for an ordinary name. Bracketed text is a gloss, not a list ("obesity (coded, including BMI 30 or
 * more)"); "/" joins a ratio or a unit ("BUN/creatinine", "kg/m2"), not alternatives.
 */
const LIST_SEPARATOR = /\s*(?:[,;，；、]|\band\/or\b|\bor\b|或者?)\s*/iu;
export const listedParts = (name: string): string[] | undefined => {
  const bare = name.replaceAll(/\([^)]*\)|（[^）]*）/gu, " ");
  const parts = bare.split(LIST_SEPARATOR).map((part) => part.trim()).filter((part) => /[\p{L}\p{N}]/u.test(part));
  return parts.length >= 2 ? parts : undefined;
};

/** Words of `requested` that none of `names` carries; empty when the concept covers the request. Han text is not judged here. */
export const uncoveredWords = (requested: ReadonlyArray<string | undefined>, names: ReadonlyArray<string | undefined>): string[] => {
  const form = judgedForm(requested);
  if (!form) return [];
  const content = words(form).filter((word) => !IGNORED.has(word));
  // A list name carries a request only when the request names every member ("propofol, midazolam or lorazepam" is not "midazolam"):
  // otherwise one member would stand for the whole group.
  const carries = (name: string): boolean => (listedParts(name) ?? []).every((part) => words(part).filter((word) => !IGNORED.has(word)).every((word) => content.includes(word)));
  const aliasSets = names.filter((name): name is string => Boolean(name) && !/\p{Script=Han}/u.test(name as string)).map((name) => carries(name) ? new Set(words(name)) : new Set<string>());
  // One alias must carry the whole request.
  return aliasSets.length ? aliasSets.map((alias) => content.filter((word) => !alias.has(word))).reduce((a, b) => b.length < a.length ? b : a) : content;
};

/**
 * The text a match is judged against: the words the researcher wrote when they are English, because a model's normalised label may
 * have dropped a qualifier ("sepsis with myocardial injury" normalised to "sepsis"); the model's English label only when the request is
 * not English (the Chinese words cannot be compared with English names). Undefined when there is nothing English to judge.
 */
const judgedForm = (requested: ReadonlyArray<string | undefined>): string | undefined => {
  const [written, ...others] = requested;
  if (written && !/\p{Script=Han}/u.test(written)) return written;
  return others.find((text): text is string => Boolean(text) && !/\p{Script=Han}/u.test(text as string));
};

/**
 * Does one dictionary entry carry enough of the request to belong to its mapping? Most of the content words must be in the entry's
 * name (all of them when there are two or fewer), so "acute kidney injury" accepts the dictionary's "Acute kidney failure" while
 * "type 2 myocardial infarction" refuses "ST elevation myocardial infarction of anterior wall".
 */
export const entryCarriesRequest = (requested: ReadonlyArray<string | undefined>, label: string): boolean => {
  const form = judgedForm(requested);
  if (!form || /\p{Script=Han}/u.test(label)) return true;
  const have = new Set(words(label));
  const content = words(form).filter((word) => !IGNORED.has(word));
  if (!content.length) return true;
  const covered = content.filter((word) => have.has(word)).length;
  return content.length <= 2 ? covered === content.length : covered / content.length >= 0.6;
};

/**
 * Raised whenever a rule that decides what a live search may map changes (this file, the entry coverage, the resolver's guards).
 * A store that holds mappings found under an older version drops them and finds them again.
 */
export const DISCOVERY_RULES_VERSION = "2026-12-05.fidelity-12";

/** The words of a request that carry its meaning (grammar, measurement and time words removed). */
export const contentWords = (text: string): string[] => words(text).filter((word) => !IGNORED.has(word));

/**
 * The Chinese counterpart of the ignored words: grammar and connectives, how a thing was measured or given, and care-setting and time
 * words the study frame carries separately. They are stripped only at the edges of what is left of a phrase once the concept's own
 * Chinese name is taken out, never inside a word (前列腺 keeps its 前; 术后 keeps 术, so a surgery qualifier is still reported).
 * Like the English list it is closed: a Chinese word outside it is a qualifier until a name of the concept carries it.
 */
const HAN_IGNORED = [
  "的", "之", "和", "与", "及", "以及", "或", "或者", "并", "且", "在", "中", "时", "于", "为", "对", "等", "有", "患有", "合并", "伴有", "伴发", "伴", "并发",
  "使用", "应用", "用药", "治疗", "疗法", "给药", "暴露", "补充", "水平", "数值", "值", "浓度", "检测", "测定", "测量", "计数", "结果", "输注", "注射",
  "剂量", "用量", "风险", "发生率", "发生", "发病率", "发病", "百分比", "比例", "比率", "率", "患病", "总", "任何", "患者", "病人", "人群", "者", "血清", "血浆", "全血", "动脉血", "静脉血", "血",
  "药物", "药品", "情况", "是否", "需要", "接受", "给予",
  "入院时", "入院后", "入院前", "入院", "住院期间", "住院时", "住院", "院内", "在院", "期间", "之前", "之后", "以前", "以后", "前", "后", "内",
  "每日", "每天", "每", "日均", "累计", "抗凝", "延长", "首次", "第一次", "初次", "首日", "第一天", "当天", "当日", "早期", "基线", "天", "日", "小时", "周", "月", "年",
  "重症监护室", "重症监护病房", "重症监护", "监护室", "监护病房", "病房",
].sort((a, b) => b.length - a.length);
const HAN = /\p{Script=Han}/u;
const compactHan = (text: string): string => text.normalize("NFKC").replaceAll(/[（(][^）)]*[）)]/gu, "").replaceAll(/\s+/gu, "");
/** What is left of a Chinese segment once ignored words are taken off its edges; Latin letters, digits and signs are judged elsewhere. */
const hanCore = (segment: string): string => {
  let rest = segment.replaceAll(/[^\p{Script=Han}]+/gu, "");
  for (let changed = true; changed && rest;) {
    changed = false;
    for (const word of HAN_IGNORED) {
      if (rest.startsWith(word)) { rest = rest.slice(word.length); changed = true; }
      if (rest.endsWith(word)) { rest = rest.slice(0, rest.length - word.length); changed = true; }
    }
  }
  return rest;
};

/**
 * Chinese words of the request that the concept's Chinese names leave over: every Chinese name of the concept found in the request is
 * taken out, and what remains (edges cleaned) is a qualifier the concept does not carry ("脓毒症合并心肌损伤" against 脓毒症 leaves
 * 心肌损伤; "尿钠" against 钠 leaves 尿). Undefined when no Chinese name of the concept occurs in the request: then the Chinese words
 * cannot be compared at all.
 */
export const uncoveredHan = (written: string, names: ReadonlyArray<string | undefined>): string[] | undefined => {
  const request = compactHan(written);
  if (!HAN.test(request)) return [];
  // A Chinese list name ("丙泊酚、咪达唑仑或劳拉西泮") names a group, so it does not carry one of its members.
  const han = [...new Set(names.filter((name): name is string => Boolean(name) && HAN.test(name as string) && !listedParts(name as string)).map(compactHan).filter((name) => HAN.test(name)))]
    .filter((name) => request.includes(name)).sort((a, b) => b.length - a.length);
  if (!han.length) return undefined;
  let segments = [request];
  for (const name of han) segments = segments.flatMap((segment) => segment.split(name));
  return [...new Set(segments.map(hanCore).filter(Boolean))];
};

/**
 * A Chinese request joined by a connective names a concept and its qualifier: "A合并B", "A伴B" (A with B), "A所致B", "A相关B" (B due
 * to or associated with A). When the model's English label has a single content word it cannot carry both parts, so the qualifier side
 * is reported. Used only when no Chinese name of the concept occurs in the request (otherwise uncoveredHan judges it word by word).
 */
const HAN_CONNECTIVES: Array<[RegExp, "after" | "before"]> = [
  [/继发于|合并|伴有|伴发|并发|伴/u, "after"],
  [/所致的?|引起的?|导致的?|相关的?|相关性/u, "before"],
];
const connectiveQualifier = (written: string, label: string | undefined): string[] => {
  const request = compactHan(written);
  if (!label || HAN.test(label) || contentWords(label).length > 1) return [];
  for (const [pattern, side] of HAN_CONNECTIVES) {
    const match = pattern.exec(request);
    if (!match) continue;
    const before = hanCore(request.slice(0, match.index)); const after = hanCore(request.slice(match.index + match[0].length));
    if (before.length < 2 || after.length < 2) return [];
    return [side === "after" ? after : before];
  }
  return [];
};

/** The researcher's own words for the uncovered stems, in the order written ("myocardial injury", not "myocardial, injury"). */
const writtenForms = (text: string, stems: readonly string[]): string[] => {
  const wanted = new Set(stems);
  return [...new Set(text.normalize("NFKC").replaceAll(HORIZON, " ").split(/[^\p{L}\p{N}]+/u).filter((word) => word && wanted.has(stem(word.toLocaleLowerCase("en-US")))))];
};

/** How a qualifier gap was found: English words against the concept's names, Chinese words against its Chinese names, or the structure of a Chinese phrase whose English label is a single word. */
export type QualifierGapBasis = "words" | "chinese_names" | "chinese_structure";
export interface QualifierGap {
  /** The words of the request the concept does not carry, as the researcher wrote them. */
  uncovered: string[];
  /** The name of the concept that is analysed instead: its name that the request contains when there is one (“Sepsis”, not “Diagnosis code set matching …”). */
  concept: string;
  basis: QualifierGapBasis[];
}

/**
 * Does the selected concept carry every qualifier of what the researcher wrote? `written` is the researcher's phrase for the variable
 * (Chinese or English), `label` the model's English label of it, `names` the concept's labels and synonyms (English first). English
 * words are judged by uncoveredWords; Chinese words against the concept's Chinese names, or, without one, by the structure of the
 * phrase. Undefined when nothing is left over.
 */
export const qualifierGap = (input: { written: string; label?: string | undefined; names: ReadonlyArray<string | undefined> }): QualifierGap | undefined => {
  const english = uncoveredWords([input.written, input.label], input.names);
  const judged = judgedForm([input.written, input.label]) ?? "";
  const han = HAN.test(input.written) ? uncoveredHan(input.written, input.names) : [];
  const structure = han === undefined ? connectiveQualifier(input.written, input.label) : [];
  const uncovered = [...new Set([...(english.length ? writtenForms(judged, english) : []), ...(han ?? []), ...structure])];
  if (!uncovered.length) return undefined;
  const basis: QualifierGapBasis[] = [...(english.length ? ["words" as const] : []), ...(han?.length ? ["chinese_names" as const] : []), ...(structure.length ? ["chinese_structure" as const] : [])];
  // The concept is named by the alias the request contains (a generalisation of it) when there is one, otherwise by its first name.
  const have = new Set(contentWords(judged));
  const latin = input.names.filter((name): name is string => Boolean(name) && !HAN.test(name as string));
  const contained = latin.map((name) => ({ name, words: contentWords(name.replaceAll(/\s*\([^)]*\)/gu, " ")) })).filter(({ words: parts }) => parts.length > 0 && parts.every((word) => have.has(word)));
  const concept = contained.sort((a, b) => b.words.length - a.words.length)[0]?.name.replaceAll(/\s*\([^)]*\)/gu, "").trim() ?? latin[0] ?? input.label ?? "";
  return { uncovered, concept, basis };
};
