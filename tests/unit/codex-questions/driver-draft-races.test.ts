/** Native draft ownership is rechecked before question navigation (PRD §4). */
import { expect, test } from "vitest";
import { draftMatches } from "../../../src/codex/questions/draft.ts";
import { answerBlocking, answerQueued } from "../../../src/codex/questions/driver.ts";
import { matchesQuestion, questionView } from "../../../src/codex/questions/frame.ts";
import type { QuestionFrame, QuestionIo } from "../../../src/core/questions/adapter.ts";
import { questionAnswerFailed } from "../../../src/core/questions/errors.ts";
import { editorFrame } from "./editor-fixtures.ts";
import { captured, definitions, frame, scriptedIo } from "./helpers.ts";

function replaced(io: QuestionIo, replacement: QuestionFrame): QuestionIo {
  return {
    ...io,
    write: (_input, expected) => {
      if (expected(replacement)) throw new Error("Human draft received navigation");
      throw questionAnswerFailed();
    },
  };
}
const modal = definitions("blocking-records.json");
const queued = definitions("async-records.json");
const first = captured("blocking-modal-first.txt");
const notes = frame(
  first.text.replace(
    "tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt",
    "› Human notes\n\n  tab or esc to clear notes | enter to submit answer",
  ),
);
test.each([
  0, 1,
])("human notes opened before modal navigation are preserved (%i)", async (index) => {
  const scripted = scriptedIo(first, []);
  await expect(
    answerBlocking(
      modal,
      [{ optionIndexes: [index] }, { optionIndexes: [0] }],
      replaced(scripted.io, notes),
      () => {},
    ),
  ).rejects.toMatchObject({ code: "question_answer_failed" });
  expect(scripted.writes).toEqual([]);
});
const choice = captured("async-editor-first.txt");
const otherDraft = editorFrame(
  frame(
    choice.text
      .replace("  › 1. Amber", "    1. Amber")
      .replace("    3. Other", "  › 3. Human reason"),
  ),
  { editorLine: "  › 3. Human reason", cursorLineBefore: "  › 3. Human reason", dimmed: false },
);
test("queued listed-option answers preserve a human Other draft", async () => {
  expect(matchesQuestion(questionView(otherDraft)!, queued[0]!)).toBe(true);
  const scripted = scriptedIo(otherDraft, []);
  await expect(
    answerQueued(queued, { optionIndexes: [0] }, 0, scripted.io, () => {}),
  ).rejects.toMatchObject({ code: "question_answer_failed" });
  expect(scripted.writes).toEqual([]);
});
test("a numbered continuation in a queued title cannot hide a person's Other draft", async () => {
  const wrappedTitle = `${queued[0]!.prompt} 3. Other`;
  const wrapped = editorFrame(
    frame(
      otherDraft.text.replace(`\n  ${queued[0]!.prompt}`, `\n  ${queued[0]!.prompt}\n  3. Other`),
    ),
    {
      editorLine: "  › 3. Human reason",
      cursorLineBefore: "  › 3. Human reason",
      dimmed: false,
    },
  );
  const questions = [{ ...queued[0]!, prompt: wrappedTitle }, ...queued.slice(1)];
  expect(matchesQuestion(questionView(wrapped)!, questions[0]!)).toBe(true);
  const scripted = scriptedIo(wrapped, [{ input: "\x1b[A" }]);
  await expect(
    answerQueued(questions, { optionIndexes: [0] }, 0, scripted.io, () => {}),
  ).rejects.toMatchObject({ code: "question_answer_failed" });
  expect(scripted.writes).toEqual([]);
});
test("queued navigation rechecks the human Other draft", async () => {
  const emptyOther = editorFrame(frame(otherDraft.text.replace("Human reason", "Other")), {
    editorLine: "  › 3. Other",
    cursorLineBefore: "  › 3. ",
    dimmed: true,
  });
  expect(matchesQuestion(questionView(emptyOther)!, queued[0]!)).toBe(true);
  expect(matchesQuestion(questionView(otherDraft)!, queued[0]!)).toBe(true);
  const scripted = scriptedIo(emptyOther, []);
  await expect(
    answerQueued(queued, { optionIndexes: [1] }, 0, replaced(scripted.io, otherDraft), () => {}),
  ).rejects.toMatchObject({ code: "question_answer_failed" });
  expect(scripted.writes).toEqual([]);
});

test("a caret in a wrapped title is outside the queued Other editor", () => {
  const first = queued[0]!;
  const continuation = "› 1. Choose the closest match.";
  const wrapped = editorFrame(
    frame(
      otherDraft.text
        .replace(`\n  ${first.prompt}`, `\n  ${first.prompt}\n  ${continuation}`)
        .replace("Human reason", "Other"),
    ),
    {
      editorLine: "  › 3. Other",
      cursorLineBefore: "  › 3. ",
      dimmed: true,
    },
  );
  const question = { ...first, prompt: `${first.prompt} ${continuation}` };
  const view = questionView(wrapped)!;
  expect(matchesQuestion(view, question)).toBe(true);
  expect(draftMatches(view, question, "")).toBe(true);
});
