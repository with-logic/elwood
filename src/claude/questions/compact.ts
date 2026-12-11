/** Recognize Claude's compact single-choice picker and its inline Other editor (C-QUESTION-03). */
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { claudeQuestionRow, normalizeClaudeQuestionText, parseClaudeQuestionRows } from "./rows.ts";
import type { ClaudeQuestionScreen } from "./screen.ts";

const choiceFooter = /^ {2}↑\/↓ to navigate · enter to select · esc to cancel *$/i;
const editorFooter =
  /^ {2}↑\/↓ to navigate · enter to submit · ctrl\+g to edit in [^·]+ · esc to cancel *$/i;
const otherPlaceholder = "Type something else";

/** The frame can hold input without hook metadata. Only the complete parse below authorizes keys. */
export function compactQuestionPanel(frame: QuestionFrame) {
  const { lines } = frame;
  const end = lines.findLastIndex((line) => line.trim() !== "");
  const footer = lines[end] ?? "";
  const editing = editorFooter.test(footer);
  if (!(editing || choiceFooter.test(footer))) return undefined;
  const start = lines.findLastIndex((line) => /^ {2}Ask · \S/.test(line));
  if (start < 1 || !/^[─━]{3,}$/.test(lines[start - 1]!)) return undefined;
  const selected = lines.findLastIndex((line) => /^ {2}❯ \d+\. /.test(line));
  if (selected <= start || frame.cursorRow < selected || frame.cursorRow >= end) return undefined;
  if (!editing && (frame.cursorRow !== selected || frame.cursorX !== 2)) return undefined;
  return { start, end, editing };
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
  const choices = content.slice(first);
  while (choices.at(-1)?.trim() === "") choices.pop();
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
    const last = panel.start + 1 + first + parsed.otherEnd;
    const before = frame.cursorLineBefore;
    if (
      frame.cursorRow !== last ||
      before === undefined ||
      !(otherEmpty || frame.lines[last]!.trimEnd() === before.trimEnd())
    )
      return undefined;
  } else if (parsed.other.trimEnd() !== otherPlaceholder) return undefined;
  return { kind: "question", questionIndex: 0, hasSubmitTab: false, ...parsed, otherEmpty };
}
