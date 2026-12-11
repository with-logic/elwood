/** Recognize Claude's compact single-choice picker and its inline Other editor (C-QUESTION-03). */
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { claudeQuestionRow, normalizeClaudeQuestionText, parseClaudeQuestionRows } from "./rows.ts";
import type { ClaudeQuestionScreen } from "./screen.ts";

const choiceFooter = /^↑\/↓ to navigate · enter to select · esc to cancel *$/i;
const editorFooter =
  /^(?:↑\/↓ to navigate · )?enter to submit · ctrl\+g to edit in [^·]+ · esc to cancel *$/i;
const otherPlaceholder = "Type something else";

/** The frame can hold input without hook metadata. Only the complete parse below authorizes keys. */
export function compactQuestionPanel(frame: QuestionFrame) {
  const { lines } = frame;
  const footer = compactFooter(lines);
  if (!footer) return undefined;
  const { start: end, editing } = footer;
  const start = lines.findLastIndex(
    (line, index) =>
      /^ {2}Ask · \S/.test(line) && index > 0 && /^[─━]{3,}$/.test(lines[index - 1]!),
  );
  if (start < 0) return undefined;
  const selected = lines.findLastIndex((line) => /^ {2}❯ \d+\. /.test(line));
  if (selected <= start || frame.cursorRow < selected || frame.cursorRow >= end) return undefined;
  if (!editing && (frame.cursorRow !== selected || frame.cursorX !== 2)) return undefined;
  return { start, end, editing };
}

/** All compact footer rows start at column two, even when the CLI omits its navigation hint. */
function compactFooter(lines: readonly string[]) {
  const last = lines.findLastIndex((line) => line.trim() !== "");
  let text = "";
  for (let start = last; start >= 0 && last - start < 3; start--) {
    const row = lines[start]!;
    if (!/^ {2}\S/.test(row)) return undefined;
    text = `${row.trim()} ${text}`.trimEnd();
    const editing = editorFooter.test(text);
    if (editing || choiceFooter.test(text)) return { start, editing };
  }
  return undefined;
}

export function compactClaudeQuestion(
  frame: QuestionFrame,
  questions: readonly QuestionDefinition[],
): ClaudeQuestionScreen | undefined {
  const panel = compactQuestionPanel(frame);
  if (!panel || questions.length !== 1) return undefined;
  const question = questions[0]!;
  if (
    question.selection !== "single" ||
    frame.lines[panel.start]!.trimEnd() !== `  Ask · ${question.header}`
  )
    return undefined;
  const body = frame.lines.slice(panel.start + 1, panel.end);
  if (body.some((line) => line.trim() && !line.startsWith("  "))) return undefined;
  const content = body.map((line) => line.slice(2));
  const first = content.findIndex((line) => claudeQuestionRow.test(line));
  if (
    first < 0 ||
    normalizeClaudeQuestionText(content.slice(0, first).join(" ")) !==
      normalizeClaudeQuestionText(question.prompt)
  )
    return undefined;
  const firstRow = panel.start + first + 1;
  const choices = content.slice(first).map((line) => line.trimEnd());
  // A trailing LF leaves an empty row under the live editor cursor. Only discard rows below it.
  while (choices.at(-1) === "" && firstRow + choices.length - 1 > frame.cursorRow) choices.pop();
  const parsed = parseClaudeQuestionRows(question, choices, false);
  if (!parsed) return undefined;
  const otherSelected = parsed.cursor === question.options.length;
  if (otherSelected !== panel.editing) return undefined;
  const prefix = `  ❯ ${parsed.cursor + 1}. `;
  const otherEmpty =
    otherSelected &&
    parsed.other.trimEnd() === otherPlaceholder &&
    frame.cursorLineBefore === prefix;
  if (otherSelected) {
    const last = firstRow + parsed.otherEnd;
    const before = frame.cursorLineBefore;
    if (
      frame.cursorRow !== last ||
      before === undefined ||
      !(otherEmpty || frame.lines[last]!.trimEnd() === before.trimEnd())
    )
      return undefined;
  } else if (parsed.other.trimEnd() !== otherPlaceholder) return undefined;
  return {
    kind: "question",
    questionIndex: 0,
    hasSubmitTab: false,
    ...parsed,
    otherPlaceholder: otherEmpty ? "compact" : undefined,
  };
}
