/** Captured native layouts, cursor ownership, and draft safety (PRD §4). */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { blockingQuestionVisible } from "../../../src/codex/questions/chrome.ts";
import { matchesQuestion, questionView, queuedBadge } from "../../../src/codex/questions/frame.ts";
import { codexScreenFactTable } from "../../../src/codex/screen-table.ts";
import type { QuestionDefinition } from "../../../src/core/questions/types.ts";
import { readScreenFacts } from "../../../src/core/screen-facts.ts";
import { captured, frame, withDrawnRows } from "./helpers.ts";
import { snapshot } from "./snapshot-fixtures.ts";

test("recognizes modal input blocking independently of queued availability", () => {
  expect(blockingQuestionVisible(captured("blocking-modal-first.txt").text)).toBe(true);
  expect(blockingQuestionVisible(captured("blocking-modal-note.txt").text)).toBe(true);
  expect(blockingQuestionVisible("")).toBe(false);
  expect(blockingQuestionVisible("Question 1/2 (2 unanswered)\nOther footer")).toBe(false);
  expect(blockingQuestionVisible(captured("async-editor-first.txt").text)).toBe(true);
  expect(questionView(captured("blocking-modal-first.txt"))).toMatchObject({
    kind: "blocking",
    index: 0,
    count: 2,
    selected: 0,
    notes: false,
  });
  expect(questionView(captured("blocking-modal-note.txt"))).toMatchObject({
    kind: "blocking",
    index: 1,
    selected: 2,
    notes: true,
  });
  expect(queuedBadge(captured("async-badge.txt"))).toBe(2);
  const singular = snapshot("async-collapsed-after-escape.json");
  expect(queuedBadge({ ...singular, cursorRow: singular.cursorY })).toBe(1);
  expect(
    readScreenFacts(codexScreenFactTable, {
      text: captured("blocking-modal-first.txt").text,
      title: "",
    }).facts.blocking_prompt_visible,
  ).toBe(true);
});
const countdownBadge = readFileSync(
  new URL("../../fixtures/codex-0.177.4/questions/countdown-badge.txt", import.meta.url),
  "utf8",
);

test("C-QUESTION-04 reads the count on a Codex 0.177.4 countdown badge with its answer shortcut", () => {
  expect(queuedBadge(frame(countdownBadge))).toBe(1);
  expect(
    queuedBadge(frame(countdownBadge.replace("⇧← to answer", "unknown shortcut"))),
  ).toBeUndefined();
});

test.each([
  "16s ago",
  "unknown",
  "16s · enter submit",
  "",
])("C-QUESTION-04 rejects unknown countdown suffix %j", (suffix) => {
  expect(queuedBadge(frame(countdownBadge.replace("16s", suffix)))).toBeUndefined();
});

test("C-QUESTION-04 a Codex 0.171 standalone modal omits the question navigation hint", () => {
  const text = readFileSync(
    new URL("../../fixtures/codex-0.171.0/questions/blocking-modal-single.txt", import.meta.url),
    "utf8",
  );
  expect(blockingQuestionVisible(text)).toBe(true);
  expect(questionView(frame(text))).toMatchObject({
    kind: "blocking",
    index: 0,
    count: 1,
    selected: 0,
    notes: false,
  });
  const unsupported = text.replace("1/1 (1 unanswered)", "1/2 (2 unanswered)");
  expect(blockingQuestionVisible(unsupported)).toBe(true);
  expect(questionView(frame(unsupported))).toBeUndefined();
});
test("rejects partial, unknown, quoted and stale cursor layouts", () => {
  const first = captured("async-editor-first.txt");
  for (const invalid of [
    frame(""),
    frame("enter submit   ⌃] skip   ⇧→ main prompt"),
    frame(
      "tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt",
    ),
    frame(first.text.replace("1 of 2", "0 of 2")),
    frame(first.text.replace("1 of 2", "3 of 2")),
    { ...first, cursorRow: -1 },
    { ...first, cursorRow: 100 },
    { ...first, cursorRow: 0 },
    frame(`${first.text.trimEnd()}\n› normal composer`),
    frame(`${first.text.trimEnd()}\n» normal composer`),
  ])
    expect(questionView(invalid)).toBeUndefined();
  const badge = captured("async-badge.txt");
  for (const invalid of [
    frame(""),
    frame("• Queued follow-up inputs"),
    frame(badge.text.replace("⇧← to answer", "new binding")),
    frame(badge.text.replaceAll("› Ask Codex to do anything", "no composer")),
  ])
    expect(queuedBadge(invalid)).toBeUndefined();
});
test("validates full prompt and ordered option labels", () => {
  const view = questionView(captured("async-editor-first.txt"))!;
  const question: QuestionDefinition = {
    prompt: "ELWOOD_ASYNC_COLOR: Which color?",
    options: [{ label: "Amber" }, { label: "Blue" }],
    selection: "single",
    textMode: "alternative",
    supportsSecretInput: false,
  };
  expect(matchesQuestion(view, question)).toBe(true);
  expect(matchesQuestion(view, { ...question, prompt: "Other" })).toBe(false);
  expect(matchesQuestion(view, { ...question, options: [{ label: "Blue" }] })).toBe(false);
  expect(matchesQuestion(view, { ...question, options: [{ label: "Missing" }] })).toBe(false);
  expect(
    matchesQuestion(view, {
      ...question,
      options: [{ label: "Amber", description: "Warm" }, { label: "Blue" }],
    }),
  ).toBe(false);
  const described = {
    ...question,
    options: [{ label: "Amber", description: "Warm" }, { label: "Blue" }],
  };
  const withDescription = (description: string) =>
    withDrawnRows(
      view,
      view.rawBody.map((line) => line.replace("1. Amber", `1. Amber  ${description}`)),
    );
  expect(matchesQuestion(withDescription("Warm"), described)).toBe(true);
  expect(matchesQuestion(withDescription("Cold"), described)).toBe(false);
  const quoted = withDrawnRows(
    view,
    view.rawBody
      .map((line) => (line.trim() === question.prompt ? "  Foreign heading" : line))
      .concat(`  ${question.prompt}`),
  );
  expect(matchesQuestion(quoted, question)).toBe(false);
  expect(
    matchesQuestion(
      withDrawnRows(
        view,
        view.rawBody.filter((line) => line.trim() !== "1 of 2"),
      ),
      question,
    ),
  ).toBe(false);
});

test("later queued pages accept the previous-question footer", () => {
  const later = captured("async-editor-first.txt")
    .text.replace("1 of 2", "2 of 2")
    .replace("⇧→ main prompt", "⇧→ prev question");
  expect(questionView(frame(later))).toMatchObject({ kind: "queued", index: 1, count: 2 });
});

test("C-QUESTION-04 ultra composer retains the queued-question badge", () => {
  const badge = captured("async-badge.txt");
  expect(
    queuedBadge(
      frame(badge.text.replaceAll("› Ask Codex to do anything", "» Ask Codex to do anything")),
    ),
  ).toBe(2);
});
