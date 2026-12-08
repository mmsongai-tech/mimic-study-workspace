/**
 * The rules for AI coding assistants live in several places: AGENTS.md (first section), CLAUDE.md, the README and release notes, and
 * the section "Recommended: let an AI coding assistant guide the installation" of both client guides with its copy-ready prompt. These
 * checks keep them consistent with each other and with the guides' own steps and commands, so a renamed step, a new command that
 * carries the data file, or an edit to one copy of the prompt fails here instead of reaching a clinician.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GUIDE_STEPS } from "../index.js";

const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const read = (path: string): string => readFileSync(join(repositoryRoot, path), "utf8");
const guides = { macos: read("docs/client-guide/macos.md"), windows: read("docs/client-guide/windows.md") };
const agents = read("AGENTS.md");
const assistantRules = agents.slice(0, agents.indexOf("\n# Repository instructions"));
const claude = read("CLAUDE.md");
const readme = read("README.md");
const releaseNotes = read("docs/client-guide/release-notes.md");

const AI_HEADINGS = ["推荐：请 AI 编程助手陪您安装", "Recommended: let an AI coding assistant guide the installation"];
const UPDATE_HEADINGS = ["更新和卸载", "Updating and uninstalling"];
/** Quoted text in the assistant passages that is not a heading: the line the workspace prints once it has started. */
const NOT_HEADINGS = new Set(["工作台已启动", "The workspace is running"]);

const lines = (text: string): string[] => text.split("\n");
const isHeadingLine = (line: string): boolean => /^#{1,3} /u.test(line);
/** Heading texts (levels 1-3), without the step number. */
const headings = (text: string): string[] => lines(text).filter(isHeadingLine).map((line) => line.replace(/^#{1,3} (?:\d+\. )?/u, ""));
/** NAME is a heading, or the start of one that goes on with its time or note in brackets or after a colon. */
const namesHeading = (name: string, names: string[]): boolean =>
  names.some((heading) => heading === name || ["（", " (", "：", ":"].some((after) => heading.startsWith(name + after)));
/** Each level-3 section whose heading text is one of WANTED, up to the next heading of level 1-3. */
const sections = (text: string, wanted: string[]): string[] => {
  const all = lines(text); const found: string[] = [];
  all.forEach((line, index) => {
    if (!wanted.some((heading) => line.replace(/^### (?:\d+\. )?/u, "") === heading && line.startsWith("### "))) return;
    let end = index + 1;
    while (end < all.length && !isHeadingLine(all[end] ?? "")) end += 1;
    found.push(all.slice(index, end).join("\n"));
  });
  return found;
};
/** The passages of a text that talk about the assistant: its sections, and any other line that names it. */
const assistantPassages = (text: string): string =>
  [...sections(text, AI_HEADINGS), ...lines(text).filter((line) => /AI 编程助手|AI coding assistant/u.test(line))].join("\n");
/** Names in Chinese “…” or English "…" quotes, inline code left out. */
const quotedNames = (text: string): string[] =>
  [...text.replace(/`[^`\n]*`/gu, "").matchAll(/“([^”\n]+)”|"([^"\n]+)"/gu)].map((match) => match[1] ?? match[2] ?? "");
/** The copy-ready prompt of a section: the text between ```text and the closing ```. */
const promptOf = (section: string): string => {
  const match = /\n```text\n([\s\S]*?)\n```/u.exec(section);
  assert.ok(match, `no prompt block in:\n${section.slice(0, 200)}`);
  return match[1] ?? "";
};
/** The lines under a prompt's "数据规则：" or "Data rules:" line, up to the next blank line. */
const dataRules = (prompt: string, title: string): string[] => {
  const all = lines(prompt); const start = all.indexOf(title);
  assert.ok(start >= 0, `no "${title}" line in the prompt`);
  const end = all.findIndex((line, index) => index > start && line === "");
  return all.slice(start + 1, end < 0 ? undefined : end);
};
/** Commands of the fenced bash blocks of a guide, one per line. */
const fencedCommands = (text: string): string[] =>
  [...text.matchAll(/```bash\n([\s\S]*?)\n```/gu)].flatMap((match) => lines(match[1] ?? "")).filter((line) => line.trim() !== "");

test("every step that the assistant passages and the script messages name is a heading of the guides", () => {
  for (const [platform, guide] of Object.entries(guides)) {
    assert.equal(sections(guide, AI_HEADINGS).length, 2, `${platform}: one assistant section in Chinese and one in English`);
    const names = headings(guide);
    for (const name of quotedNames(assistantPassages(guide))) {
      assert.ok(NOT_HEADINGS.has(name) || namesHeading(name, names), `${platform}.md names "${name}", which is not one of its headings`);
    }
    for (const step of Object.values(GUIDE_STEPS)) {
      for (const name of [...quotedNames(step.zh), ...quotedNames(step.en)]) assert.ok(namesHeading(name, names), `${platform}.md has no step "${name}"`);
    }
  }
  // The other files may name a step of either guide, or a heading of AGENTS.md or the README.
  const known = [...headings(guides.macos), ...headings(guides.windows), ...headings(agents), ...headings(readme)];
  const passages = { "AGENTS.md": assistantRules, "CLAUDE.md": claude, "README.md": assistantPassages(readme), "release-notes.md": assistantPassages(releaseNotes) };
  for (const [file, text] of Object.entries(passages)) {
    assert.ok(text.trim() !== "", `${file}: no passage about the assistant`);
    for (const name of quotedNames(text)) assert.ok(NOT_HEADINGS.has(name) || namesHeading(name, known), `${file} names "${name}", which is not a heading`);
  }
});

test("each guide's prompt is the same in its Chinese and English parts, and both guides give the assistant the same data rules", () => {
  const prompts = Object.fromEntries(Object.entries(guides).map(([platform, guide]) => {
    const [chinese, english] = sections(guide, AI_HEADINGS).map(promptOf);
    assert.equal(chinese, english, `${platform}: the prompt differs between the Chinese and the English part`);
    return [platform, chinese ?? ""];
  }));
  for (const title of ["数据规则：", "Data rules:"]) {
    const macos = dataRules(prompts.macos ?? "", title);
    assert.ok(macos.length >= 5 && macos.every((line) => line.startsWith("- ")), `${title}\n${macos.join("\n")}`);
    assert.deepEqual(dataRules(prompts.windows ?? "", title), macos, `the Mac and Windows prompts differ under "${title}"`);
  }
});

test("the assistant rules name no script, and every guide command that carries the data file passes it as MIMIC_LOCAL_ARCHIVE to a script that reads it", () => {
  // The rules describe what is allowed by role (the guide's commands, the MIMIC_LOCAL_ARCHIVE=… part), so a new or renamed script
  // needs no change in the rules; the guide's commands themselves are checked below.
  const rules = { "AGENTS.md": assistantRules, "CLAUDE.md": claude, "README.md": sections(readme, AI_HEADINGS).join("\n"), "macos.md": sections(guides.macos, AI_HEADINGS).join("\n"), "windows.md": sections(guides.windows, AI_HEADINGS).join("\n") };
  for (const [file, text] of Object.entries(rules)) assert.doesNotMatch(text, /scripts\//u, `${file}: the assistant rules name a script`);
  for (const [platform, guide] of Object.entries(guides)) {
    let archiveCommands = 0;
    for (const command of fencedCommands(guide)) {
      assert.doesNotMatch(command, /\.local|-derived\.zip/u, `${platform}: a guide command names .local or the derived file, which the assistant rules forbid:\n${command}`);
      if (!/mimic-iv-3\.1|MIMIC_LOCAL_ARCHIVE/u.test(command)) continue;
      archiveCommands += 1;
      const assignment = /MIMIC_LOCAL_ARCHIVE="\$HOME\/mimic\/mimic-iv-3\.1\.zip"/u;
      assert.match(command, assignment, `${platform}: the data file is passed some other way than MIMIC_LOCAL_ARCHIVE:\n${command}`);
      assert.doesNotMatch(command.replace(assignment, ""), /mimic-iv-3\.1/u, `${platform}: the data file appears outside MIMIC_LOCAL_ARCHIVE:\n${command}`);
      const script = /\bbash (scripts\/[\w.-]+)/u.exec(command)?.[1];
      assert.ok(script && existsSync(join(repositoryRoot, script)), `${platform}: no script found in:\n${command}`);
      assert.match(read(script), /MIMIC_LOCAL_ARCHIVE/u, `${platform}: ${script} does not read MIMIC_LOCAL_ARCHIVE`);
    }
    assert.ok(archiveCommands >= 2, `${platform}: expected the install and the start command`);
    // Commands written inline: one that touches .local belongs to the update step, which the person runs; none names the data files.
    const updateStep = sections(guide, UPDATE_HEADINGS).join("\n");
    for (const [, command] of guide.matchAll(/`([^`\n]* [^`\n]*)`/gu)) {
      if (!command) continue;
      assert.doesNotMatch(command, /mimic-iv-3\.1\.zip|-derived\.zip/u, `${platform}: an inline command names the data files:\n${command}`);
      if (command.includes(".local")) assert.ok(updateStep.includes(`\`${command}\``), `${platform}: an inline command outside the update step names .local:\n${command}`);
    }
  }
});

test("CLAUDE.md imports AGENTS.md and, like AGENTS.md, keeps maintainers out of the rules for assistants", () => {
  assert.ok(lines(claude).includes("@AGENTS.md"), claude);
  assert.match(claude, /Maintainers developing this repository/u);
  assert.match(assistantRules, /^# For AI assistants helping someone install or run this tool\n/u);
  assert.match(assistantRules, /Maintainers developing this repository/u);
});
