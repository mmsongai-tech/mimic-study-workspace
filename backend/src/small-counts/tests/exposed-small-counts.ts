/**
 * Test helper: finds a count from 1 to 9 printed exactly next to something it counts, in any rendered text (Markdown, plain
 * text, Word paragraphs and cells, R labels). It knows nothing about how the text was built, so it catches a count from any
 * source, not only the ones a fix touched. A hit is returned with its surroundings so a failure names the place.
 *
 * A digit counts as standalone when it is not part of a larger number, a decimal or an identifier ("f1", "Q2", "1.0.0").
 * It is a count when a count word sits right before it ("Cohort: 5", "remaining 7", "n=5", "events | 6", "剩余 7",
 * "排除（…）：5") or right after it ("5 patients", "3 of 40 rows", "5 例", "3 个结局事件"), when it is an "n (%)" cell
 * ("5 (12.5%)"), or when it is the whole cell of a table column or row that a count word heads ("at_risk", "N", "events").
 */

/** Words that name what a number counts, in English and Chinese, including the result keys R writes. */
const COUNT_WORD = String.raw`(?:patients?|admissions?|ICU stays?|analysis units?|units?|rows?|records?|events?|pairs?|matched[ _]pairs|treated[ _]unmatched|train[ _]rows|test[ _]rows|imputed[ _]rows|imputed[ _]incomplete[ _]rows|effective[ _]sample(?:[ _]size)?|exposed|unexposed|excluded|remaining|cohort|at[ _]risk|missing|used by the model(?: \([^)]*\))?|n|N|例(?:患者)?|名患者|次住院|住院|剩余|排除|进入队列|行|个结局事件|结局事件|个事件|事件|配对|暴露组?|未暴露组?|非暴露组|条记录|缺失|模型实际纳入(?:（[^）]*）)?)`;
// Not part of a number or identifier, and not a rule ("≥ 5", "<10" is never matched: its digits are two).
const SMALL = String.raw`(?<![A-Za-z\d.,_-]|[<>≤≥]\s?)([1-9])(?!\d|[.,]\d|[A-Za-z])`;

const BEFORE = new RegExp(String.raw`(?<![A-Za-z])${COUNT_WORD}\s*(?:[(（].*?[)）])?\s*[:：=|]?\s*${SMALL}`, "giu");
const AFTER = new RegExp(String.raw`${SMALL}\s*(?:of\s+[<\d,]+\s+)?(?:first eligible\s+)?${COUNT_WORD}(?![A-Za-z])`, "giu");
const N_PERCENT = new RegExp(String.raw`${SMALL} \(\d+(?:\.\d+)?%\)`, "gu");
const WHOLE_WORD = new RegExp(String.raw`^${COUNT_WORD}$`, "iu");
const WHOLE_SMALL = /^[1-9]$/u;

export interface SmallCountHit { rule: string; text: string }

const around = (line: string, index: number): string => line.slice(Math.max(0, index - 40), index + 40);

/** Hits in free text, line by line; table separators and padding are collapsed so a padded plain-text table reads like a sentence. */
export const findInText = (text: string): SmallCountHit[] => {
  const hits: SmallCountHit[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.replace(/[ \t]*\|[ \t]*/gu, " | ").replace(/[ \t]+/gu, " ");
    for (const [rule, pattern] of [["count word before", BEFORE], ["count word after", AFTER], ["n (%)", N_PERCENT]] as const) {
      for (const match of line.matchAll(pattern)) hits.push({ rule, text: around(line, match.index) });
    }
  }
  return hits;
};

/** Hits in a table: a cell that is only a small count, in a column or row headed by a count word. */
export const findInTable = (rows: string[][]): SmallCountHit[] => {
  const [header, ...body] = rows; if (!header) return [];
  const hits: SmallCountHit[] = [];
  for (const row of body) row.forEach((value, column) => {
    const cell = value.trim(); const head = (header[column] ?? "").trim(); const rowLabel = (row[0] ?? "").trim();
    if (WHOLE_SMALL.test(cell) && (WHOLE_WORD.test(head) || (column > 0 && WHOLE_WORD.test(rowLabel)))) hits.push({ rule: "table cell", text: `${head} / ${rowLabel}: ${cell}` });
  });
  return [...hits, ...rows.flatMap((row) => findInText(row.join(" | ")))];
};

/** Tables of a Markdown report: runs of lines starting with "|", the separator row dropped. */
export const markdownTables = (markdown: string): string[][][] => {
  const tables: string[][][] = []; let current: string[][] = [];
  for (const line of markdown.split("\n")) {
    if (line.startsWith("|")) {
      const cells = line.slice(1, -1).split(/(?<!\\)\|/u).map((cell) => cell.trim().replaceAll("\\|", "|"));
      if (!cells.every((cell) => /^-+$/u.test(cell))) current.push(cells);
    } else if (current.length) { tables.push(current); current = []; }
  }
  if (current.length) tables.push(current);
  return tables;
};

/** Tables of a plain-text report (two columns or more): a header line, a "---+---" line, then rows, columns split on " | ". */
export const textTables = (text: string): string[][][] => {
  const lines = text.split("\n"); const tables: string[][][] = [];
  lines.forEach((line, index) => {
    if (!/^-+(?:-\+-+)+$/u.test(line)) return;
    const rows = [lines[index - 1]!];
    for (let next = index + 1; next < lines.length && lines[next]!.includes(" | "); next += 1) rows.push(lines[next]!);
    tables.push(rows.map((row) => row.split(" | ").map((cell) => cell.trim())));
  });
  return tables;
};
