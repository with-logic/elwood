/** Verify Claude's compact questionnaire against the live cursor and hook choices (C-QUESTION-03). */
import { expect, test } from "vitest";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { parseClaudeQuestionScreen } from "../../../src/claude/questions/screen.ts";
import { definitions, frame, registry } from "./helpers.ts";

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
test("C-QUESTION-03 distinguishes the empty compact editor from typed text equal to its placeholder", () => {
  expect(readEditor(editor, 8, prefix)).toMatchObject({ cursor: 2, otherEmpty: true });
  expect(readEditor(editor, 8, `${prefix}Type something else`)).toMatchObject({
    otherEmpty: false,
  });
  const typed = editor.replace("Type something else", "Violet");
  expect(readEditor(typed, 8, `${prefix}Violet`)).toMatchObject({
    other: "Violet",
    otherEmpty: false,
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
  adapter.render(frame(`${text}❯ later composer`));
  expect(adapter.blocksInput()).toBe(false);
});
