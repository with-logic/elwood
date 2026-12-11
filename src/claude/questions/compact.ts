/** Recognize Claude's compact single-choice picker and its inline Other editor (C-QUESTION-03). */
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { questionFooterStart } from "./footer.ts";
import {
  type ClaudeQuestionRows,
  compactRow,
  normalizeClaudeQuestionText,
  parseClaudeQuestionRows,
} from "./rows.ts";
import type { ClaudeQuestionScreen } from "./screen.ts";

const editorIndent = " ".repeat(7);
const choiceFooter = /^↑\/↓ to navigate · enter to select · esc to cancel *$/i;
const editorFooter =
  /^(?:↑\/↓ to navigate · )?enter to submit · ctrl\+g to edit in [^·]+ · esc to cancel *$/i;
const otherPlaceholder = "Type something else";

/** A live cursor on a fenced compact picker holds ordinary input even while its footer repaints. */
export function compactQuestionStart(frame: QuestionFrame): number {
  const { lines, cursorRow, cursorX } = frame;
  const start = lines.findLastIndex(
    (line, index) =>
      /^ {2}Ask · \S/.test(line) && index > 0 && /^[─━]{3,}$/.test(lines[index - 1]!),
  );
  if (start < 0) return -1;
  const selected = lines.findLastIndex(
    (line) => line.startsWith("  ❯ ") && compactRow.test(line.slice(2)),
  );
  if (selected <= start || cursorRow < selected || cursorRow >= lines.length) return -1;
  if (cursorRow === selected) return cursorX >= 2 ? start : -1;
  // A multiline draft retains its seven-column editor indent. A later composer is elsewhere.
  return cursorX >= editorIndent.length &&
    lines
      .slice(selected + 1, cursorRow + 1)
      .every((line) => line.startsWith(editorIndent) || /^ *$/.test(line))
    ? start
    : -1;
}

/** The footer and parsed rows grant answer authority only inside the current compact panel. */
function compactQuestionPanel(frame: QuestionFrame) {
  const start = compactQuestionStart(frame);
  if (start < 0) return undefined;
  const last = frame.lines.findLastIndex((line) => line.trim() !== "");
  const edit = questionFooterStart(frame.lines, last, "  ", editorFooter);
  const end = edit >= 0 ? edit : questionFooterStart(frame.lines, last, "  ", choiceFooter);
  if (end <= frame.cursorRow) return undefined;
  return { start, end, editing: edit >= 0 };
}

/** Returns a screen only when a single-choice definition matches the full live compact panel. */
export function compactClaudeQuestion(
  frame: QuestionFrame,
  questions: readonly QuestionDefinition[],
): ClaudeQuestionScreen | undefined {
  const panel = compactQuestionPanel(frame);
  const question = questions[0];
  if (!panel || questions.length !== 1 || !question) return undefined;
  if (
    question.selection !== "single" ||
    frame.lines[panel.start]!.trimEnd() !== `  Ask · ${question.header}`
  )
    return undefined;
  const body = frame.lines.slice(panel.start + 1, panel.end);
  if (body.some((line) => line.trim() && !line.startsWith("  "))) return undefined;
  const content = body.map((line) => line.slice(2));
  const first = content.findIndex((line) => compactRow.test(line));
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
  const parsed = parseClaudeQuestionRows(question, choices, false, "compact");
  if (!parsed) return undefined;
  return readCompactCursor(frame, panel.editing, question, choices, parsed, firstRow);
}

function readCompactCursor(
  frame: QuestionFrame,
  editing: boolean,
  question: QuestionDefinition,
  choices: readonly string[],
  parsed: ClaudeQuestionRows,
  firstRow: number,
): ClaudeQuestionScreen | undefined {
  const otherSelected = parsed.cursor === question.options.length;
  if (otherSelected !== editing) return undefined;
  const prefix = `  ❯ ${parsed.cursor + 1}. `;
  const showsPlaceholderAtStart =
    otherSelected &&
    parsed.other.trimEnd() === otherPlaceholder &&
    frame.cursorLineBefore === prefix;
  if (otherSelected) {
    const last = firstRow + parsed.otherEnd;
    const before = frame.cursorLineBefore;
    const atEditorEnd = before !== undefined && frame.lines[last]!.trimEnd() === before.trimEnd();
    if (frame.cursorRow !== last || !(showsPlaceholderAtStart || atEditorEnd)) return undefined;
  } else {
    const selected = choices.findIndex((line) => line.startsWith("❯ "));
    if (
      frame.cursorX !== 2 ||
      frame.cursorRow !== firstRow + selected ||
      parsed.other.trimEnd() !== otherPlaceholder
    )
      return undefined;
  }
  return {
    kind: "question",
    questionIndex: 0,
    hasSubmitTab: false,
    ...parsed,
    otherPlaceholderEvidence: showsPlaceholderAtStart ? "compact" : undefined,
  };
}
