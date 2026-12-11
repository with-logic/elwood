/** Verify Claude's compact questionnaire against the live cursor and hook choices (C-QUESTION-03). */
import { expect, test } from "vitest";
import { answerClaudeQuestions } from "../../../src/claude/questions/answer.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { parseClaudeQuestionScreen } from "../../../src/claude/questions/screen.ts";
import { definitions, frame, registry } from "./helpers.ts";
import { scriptedQuestionIo } from "./scripted-io-helpers.ts";

// Dialog block from Claude 2.1.341 with the test's hook metadata, including the native indent.
const text = [
  "─────────────────",
  "  Ask · Color",
  "",
  "  Which test color?",
  "  ❯ 1. Amber",
  "       Warm",
  "    2. Blue",
  "       Cool",
  "    3. Type something else",
  "",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
  "",
].join("\n");
const single = definitions.slice(0, 1);
function read(screen: string, cursorX = 2, cursorRow = 4) {
  return parseClaudeQuestionScreen({ ...frame(screen), cursorX, cursorRow }, single);
}

test("C-QUESTION-03 reads the compact single-choice panel at its live cursor", () => {
  expect(read(text)).toMatchObject({
    kind: "question",
    cursor: 0,
    questionIndex: 0,
    hasSubmitTab: false,
  });
  const moved = text.replace("  ❯ 1.", "    1.").replace("    2.", "  ❯ 2.");
  expect(read(moved, 2, 6)).toMatchObject({ cursor: 1 });
});

test("C-QUESTION-03 refuses mismatched, incomplete and superseded compact frames", () => {
  expect(read(text)).toMatchObject({ cursor: 0 });
  expect(read("")).toBeUndefined();
  expect(read(text, 0)).toBeUndefined();
  expect(read(text, 2, 6)).toBeUndefined();
  for (const [old, next] of [
    ["  Ask · Color", "  Ask · Other"],
    ["─────────────────", "  From an earlier panel"],
    ["↑/↓ to navigate", "unrecognized hint"],
    ["  Which test color?", "Which test color?"],
    ["  Which test color?", "  An unrelated question"],
    ["Amber", "Red"],
    ["Type something else", "Cancel"],
    ["  ❯ 1.", "    X."],
  ] as const)
    expect(read(text.replace(old, next))).toBeUndefined();
  expect(read(`${text}❯ `)).toBeUndefined();
  expect(read(text.replace(/ {2}❯ 1\.[\s\S]*?(?= {2}↑)/, ""))).toBeUndefined();
});
const editor = text
  .replace("  ❯ 1.", "    1.")
  .replace("    3.", "  ❯ 3.")
  .replace("enter to select", "enter to submit · ctrl+g to edit in Nvim");
const prefix = "  ❯ 3. ";
function readEditor(screen: string, cursorRow: number, cursorLineBefore?: string) {
  return parseClaudeQuestionScreen(
    {
      ...frame(screen),
      cursorX: cursorLineBefore?.length ?? 0,
      cursorRow,
      ...(cursorLineBefore === undefined ? {} : { cursorLineBefore }),
    },
    single,
  );
}
test("C-QUESTION-03 reads a placeholder-shaped frame and literal text with its caret at the end", () => {
  expect(readEditor(editor, 8, prefix)).toMatchObject({
    cursor: 2,
    otherPlaceholderEvidence: "compact",
  });
  expect(readEditor(editor, 8, `${prefix}Type something else`)).toMatchObject({
    otherPlaceholderEvidence: undefined,
  });
  const typed = editor.replace("Type something else", "Violet");
  expect(readEditor(typed, 8, `${prefix}Violet`)).toMatchObject({
    other: "Violet",
    otherPlaceholderEvidence: undefined,
  });
  expect(readEditor(typed, 8, prefix)).toBeUndefined();
  expect(readEditor(editor, 8)).toBeUndefined();
  expect(readEditor(editor, 7, prefix)).toBeUndefined();
  expect(
    readEditor(
      editor.replace("enter to submit · ctrl+g to edit in Nvim", "enter to select"),
      8,
      prefix,
    ),
  ).toBeUndefined();
  expect(
    readEditor(
      text.replace("enter to select", "enter to submit · ctrl+g to edit in Nvim"),
      4,
      "  ",
    ),
  ).toBeUndefined();
});

test("C-QUESTION-03 a compact picker holds ordinary input without publishing a hookless request", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  adapter.render({ ...frame(text), cursorX: 2, cursorRow: 4 });
  expect(adapter.blocksInput()).toBe(true);
  expect(requests.list()).toEqual([]);
  adapter.render({
    ...frame(text.replace("enter to select", "unknown action")),
    cursorX: 2,
    cursorRow: 4,
  });
  expect(adapter.blocksInput()).toBe(true);
  adapter.render(frame(`${text}❯ later composer`));
  expect(adapter.blocksInput()).toBe(false);
});

test("C-QUESTION-03 reads heading-like question copy only as the prompt", () => {
  const prompt = "Ask · Which test color?";
  const input = { ...frame(text.replace("Which test color?", prompt)), cursorX: 2, cursorRow: 4 };
  expect(parseClaudeQuestionScreen(input, [{ ...definitions[0]!, prompt }])).toMatchObject({
    cursor: 0,
  });
  expect(parseClaudeQuestionScreen(input, definitions)).toBeUndefined();
  expect(
    parseClaudeQuestionScreen(input, [{ ...definitions[0]!, prompt, selection: "multiple" }]),
  ).toBeUndefined();
});

test("C-QUESTION-03 recognizes the wrapped Other footer and preserves its final empty editor row", () => {
  const wrapped = editor.replace("in Nvim · esc to cancel", "in Nvim ·\n  esc to cancel");
  expect(readEditor(editor.replace("↑/↓ to navigate · ", ""), 8, prefix)).toMatchObject({
    otherPlaceholderEvidence: "compact",
  });
  expect(readEditor(wrapped, 8, prefix)).toMatchObject({ otherPlaceholderEvidence: "compact" });
  const multiline = wrapped.replace("Type something else", "Violet\n       ");
  expect(readEditor(multiline, 9, "       ")).toMatchObject({
    otherPlaceholderEvidence: undefined,
    other: "Violet\n",
  });
});

test("C-QUESTION-03 typing the literal placeholder requires a fresh editor and an acknowledged paste", async () => {
  const request = registry().publish("color", "blocking", single)!;
  const makeFrame = (body: string, cursorRow: number, before: string) => ({
    ...frame(body),
    cursorRow,
    cursorX: before.length,
    cursorLineBefore: before,
  });
  const initial = makeFrame(text, 4, "  ");
  const blue = makeFrame(text.replace("  ❯ 1.", "    1.").replace("    2.", "  ❯ 2."), 6, "  ");
  const empty = makeFrame(editor, 8, prefix);
  const literal = makeFrame(editor, 8, `${prefix}Type something else`);
  const answers = [{ optionIndexes: [], text: "Type something else" }];
  const send = (h: ReturnType<typeof scriptedQuestionIo>) =>
    answerClaudeQuestions(request, answers, h.io);
  const entered = scriptedQuestionIo(initial, [blue, empty, literal]);
  await send(entered);
  expect(entered.writes).toEqual([
    "\x1b[B",
    "\x1b[B",
    "\x1b[200~Type something else\x1b[201~",
    "\r",
  ]);
  const ambiguous = scriptedQuestionIo(empty, []);
  await expect(send(ambiguous)).rejects.toMatchObject({ code: "question_answer_failed" });
  expect(ambiguous.writes).toEqual([]);
  const filled = scriptedQuestionIo(literal, []);
  await expect(send(filled)).rejects.toThrow("Native write was not authorized");
  expect(filled.writes).toEqual([]);
  const unacknowledged = scriptedQuestionIo(initial, [blue, empty, empty]);
  await expect(send(unacknowledged)).rejects.toThrow("Unexpected native wait stage");
  expect(unacknowledged.writes).toEqual(entered.writes.slice(0, -1));
  expect(unacknowledged.submits).toEqual([]);
  const changed = scriptedQuestionIo(initial, [blue, empty, literal]);
  const write = changed.io.write;
  changed.io.write = (key, matches, own, effect) =>
    write(key, (frame) => matches(key === "\r" ? empty : frame), own, effect);
  await expect(send(changed)).rejects.toThrow("Native write was not authorized");
  expect(changed.writes).toEqual(entered.writes.slice(0, -1));
});

test("C-QUESTION-03 reads editor text beginning with a blank row or a literal checkbox marker", () => {
  const leading = editor.replace("  ❯ 3. Type something else", "  ❯ 3.\n       Violet");
  expect(readEditor(leading, 9, "       Violet")).toMatchObject({
    other: "\nViolet",
    otherPlaceholderEvidence: undefined,
  });
  const box = editor.replace("Type something else", "[ ] Done");
  expect(readEditor(box, 8, `${prefix}[ ] Done`)).toMatchObject({
    other: "[ ] Done",
    otherPlaceholderEvidence: undefined,
  });
});
