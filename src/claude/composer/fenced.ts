/**
 * Claude's composer by structure alone, for native input-loop readiness (PRD §5.3, C-API-28): its
 * last `❯` row at column zero, with any draft rows wrapped beneath it, fenced by the composer's
 * rules directly above and below. A numbered choice at that caret, on, under or in the block above
 * it, is a question instead. Claude's unnumbered menus share the caret but have no fence. The
 * footer's mode, effort and hint words are not read, so new wording cannot hide the composer.
 */
import { hasNumberedChoiceAtCaret } from "../../runtime/readiness/option-list.ts";
import { claudeNamedBorder, claudePlainRule } from "./border.ts";

const caretRow = /^\s*❯/;
/** A wrapped draft row: two spaces, then text that starts with no caret or rule. */
const draftRow = /^ {2}[^\s❯›>─━]/;

export function claudeFencedComposer(frame: string): boolean {
  const rows = frame.split("\n").map((row) => row.trimEnd());
  const at = rows.findLastIndex((row) => caretRow.test(row));
  if (at < 1 || !rows[at]!.startsWith("❯")) return false;
  const top = rows[at - 1]!;
  if (!(claudePlainRule.test(top) || claudeNamedBorder.test(top))) return false;
  let close = at + 1;
  while (draftRow.test(rows[close] ?? "")) close++;
  return claudePlainRule.test(rows[close] ?? "") && !hasNumberedChoiceAtCaret(rows, at);
}
