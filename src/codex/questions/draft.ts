/** Verify unambiguous visible drafts; wrapped/clipped text needs owned-paste proof (PRD §4). */
import type { QuestionDefinition } from "../../core/questions/types.ts";
import type { QuestionView } from "./frame.ts";
import { type NativeDraftPlaceholder, queuedOtherLabel } from "./labels.ts";
import { readsAsWrapped } from "./selection.ts";

const selectedOptionPrefix = /^\s*› \d+\. /;
type DraftPosition = {
  readonly start: number;
  readonly prefix: string;
  readonly placeholder: NativeDraftPlaceholder;
};

/**
 * True only when a single visible editor row exactly matches `expected`; supplied
 * cursor-prefix evidence must agree. Placeholder text requires a visible cursor on
 * the editor row: dimmed at its prefix for empty input, or undimmed after the full
 * literal answer. Multiline, wrapped, clipped, and ambiguous drafts return false;
 * complete logical answers require the separate owned-paste/native-acceptance path.
 */
export function draftMatches(
  view: QuestionView,
  question: QuestionDefinition,
  expected: string,
): boolean {
  const position = draftPosition(view, question);
  if (!position || expected.includes("\n")) return false;
  const { start, prefix, placeholder } = position;
  const lines = view.rawBody;
  const remaining = lines.slice(start);
  while (remaining.at(-1)?.trim() === "") remaining.pop();
  if (remaining.length !== 1) return false;
  const text = remaining[0]!.slice(prefix.length);
  const cursor = view.cursor;
  if (text.trimEnd() === placeholder) {
    const cursorOwnsEditorRow = cursor.visible === true && cursor.row === start;
    if (!cursorOwnsEditorRow) return false;
    const expectsEmptyPlaceholder = expected === "";
    const hasEmptyPlaceholderCursor = cursor.dimmed === true && cursor.before === prefix;
    const expectsLiteralPlaceholder = expected === placeholder;
    const hasLiteralAnswerCursor = cursor.dimmed === false && cursor.before === prefix + expected;
    return expectsEmptyPlaceholder
      ? hasEmptyPlaceholderCursor
      : expectsLiteralPlaceholder && hasLiteralAnswerCursor;
  }
  if (
    cursor.before !== undefined &&
    (cursor.visible !== true || cursor.row !== start || cursor.before !== prefix + expected)
  )
    return false;
  return text === expected;
}

/**
 * Return the editor's start row relative to `view.rawBody`, its native input
 * prefix and its placeholder label; undefined means no supported editor start
 * belongs to this question/view. Position alone does not establish draft equality.
 */
export function draftPosition(
  view: QuestionView,
  question: QuestionDefinition,
): DraftPosition | undefined {
  const lines = view.rawBody;
  switch (view.kind) {
    case "blocking": {
      if (!view.notes) return undefined;
      const firstOption = lines.findIndex((line) => /^\s*(?:› )?1\. /.test(line));
      if (firstOption < 0) return undefined;
      const afterOptions = lines.findIndex((line, index) => index > firstOption && !line.trim());
      const start = lines.findIndex((line, index) => index > afterOptions && /^ {2}› /.test(line));
      return start < 0 ? undefined : { start, prefix: "  › ", placeholder: "Add notes" };
    }
    case "queued": {
      if (question.options.length > 0) {
        if (view.selected !== question.options.length) return undefined;
        const start = lines.findIndex((line) => selectedOptionPrefix.test(line));
        if (start < 0) return undefined;
        const prefix = selectedOptionPrefix.exec(lines[start]!)![0];
        return { start, prefix, placeholder: queuedOtherLabel(question) };
      }
      const start = freeTextEditorRow(view, question.prompt);
      return start < 0 ? undefined : { start, prefix: "  ", placeholder: "Type your answer" };
    }
  }
}

/** The queued title occupies contiguous rows before a blank separator and the answer field. */
export function freeTextEditorRow(view: QuestionView, prompt: string): number {
  const { body, count, index } = view;
  const first = body.findIndex((row) => row !== "");
  let start = first;
  if (count > 1) {
    if (body[first] !== `${index + 1} of ${count}`) return -1;
    start = body.findIndex((row, i) => i > first && row !== "");
  }
  const end = body.indexOf("", start + 1);
  if (start < 0 || end < 0 || !readsAsWrapped(body.slice(start, end).join("\n"), prompt)) return -1;
  return body.findIndex((row, i) => i > end && row !== "");
}
