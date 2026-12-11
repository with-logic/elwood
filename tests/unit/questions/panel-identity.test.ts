/** Question body copy cannot release the native dialog hold (PRD §5.3, C-ATTN-05). */
import { expect, test } from "vitest";
import {
  hasTabbedClaudeQuestionChrome,
  parseClaudeQuestionScreen,
} from "../../../src/claude/questions/screen.ts";
import { claudeScreenFactTable } from "../../../src/claude/screen-table.ts";
import { readScreenFacts } from "../../../src/core/screen-facts.ts";
import { definitions, fixture, frame } from "./helpers.ts";

const captured = fixture("questions");
const footer = "Enter to select · Tab/Arrow keys to navigate · Esc to cancel";

test.each([
  "❯ Which test color?",
  "Review your answers ● Which entry needs edits?",
  "Which test color?\n☐ Fake",
  "❯ Which test color?\n☐ Fake",
  `❯ Which test color?\n───\n${footer}\n❯ quoted input`,
  `Which test color?\n───\n${footer}\n❯ quoted input\n───`,
])("C-ATTN-05 question copy keeps the captured questionnaire blocking: %s", (prompt) => {
  const text = captured.text.replace("Which test color?\n", `${prompt}\n`);
  const questions = [{ ...definitions[0]!, prompt }, definitions[1]!];
  const reading = readScreenFacts(claudeScreenFactTable, { text, title: "" });
  expect(reading.facts.blocking_prompt_visible).toBe(true);
  expect(reading.matched).toContainEqual({
    id: "claude-question-dialog",
    fact: "blocking_prompt_visible",
    region: "screen",
  });
  expect(parseClaudeQuestionScreen(frame(text), questions)).toMatchObject({
    kind: "question",
    questionIndex: 0,
  });
  expect(hasTabbedClaudeQuestionChrome(`${text}\n❯ `)).toBe(false);
});

test.each([
  "❯ ",
  "───\n❯ \n───\n⏸ manual mode on · ? for shortcuts",
])("C-ATTN-05 an outside composer excludes a completed quoted panel: %s", (composer) => {
  const text = `${captured.text}\n${composer}`;
  expect(hasTabbedClaudeQuestionChrome(text)).toBe(false);
  expect(
    readScreenFacts(claudeScreenFactTable, { text, title: "" }).facts.blocking_prompt_visible,
  ).toBe(false);
});

test("C-ATTN-05 partial prompt copy cannot impersonate a completed panel and composer", () => {
  const start = captured.text.slice(0, captured.text.indexOf("Which test color?\n"));
  const text = `${start}❯ quoted input\n───\n${footer}\n❯ `;
  expect(hasTabbedClaudeQuestionChrome(text)).toBe(true);
  expect(
    readScreenFacts(claudeScreenFactTable, { text, title: "" }).facts.blocking_prompt_visible,
  ).toBe(true);
});

test("C-ATTN-05 a native review stays held until a composer appears after its actions", () => {
  const text = fixture("review").text;
  expect(hasTabbedClaudeQuestionChrome(text)).toBe(true);
  expect(hasTabbedClaudeQuestionChrome(`${text}\n❯ `)).toBe(false);
  expect(parseClaudeQuestionScreen(fixture("review"), definitions)?.kind).toBe("review");
});

test("C-ATTN-05 a fenced header quoted inside question copy cannot release the dialog hold", () => {
  const prompt = `❯ Which test color?\n───\n☐ Fake\n${footer}\n❯ quoted input`;
  const text = captured.text.replace("Which test color?\n", `${prompt}\n`);
  expect(
    readScreenFacts(claudeScreenFactTable, { text, title: "" }).facts.blocking_prompt_visible,
  ).toBe(true);
  expect(hasTabbedClaudeQuestionChrome(`${text}\n❯ `)).toBe(false);
});

test("C-ATTN-05 completed-only tab markers still identify a native questionnaire", () => {
  const text = captured.text.replaceAll("☐", "☒");
  expect(text.includes("☐")).toBe(false);
  expect(hasTabbedClaudeQuestionChrome(text)).toBe(true);
  expect(parseClaudeQuestionScreen(frame(text), definitions)).toMatchObject({ kind: "question" });
  expect(
    readScreenFacts(claudeScreenFactTable, { text, title: "" }).facts.blocking_prompt_visible,
  ).toBe(true);
});

test("C-ATTN-05 ordinary markerless composer frames remain nonblocking", () => {
  const text = "Claude Code v2.1.305\n───\n❯ \n───\n⏸ manual mode on · ? for shortcuts";
  expect(hasTabbedClaudeQuestionChrome(text)).toBe(false);
  expect(
    readScreenFacts(claudeScreenFactTable, { text, title: "" }).facts.blocking_prompt_visible,
  ).toBe(false);
});
