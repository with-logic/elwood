/**
 * A numbered option list at a CLI's last caret row: a question, whatever its wording. Native
 * input-loop readiness holds on it, since Enter there would pick an option (PRD §5.3, C-API-28).
 */

/** A row selecting or listing a numbered choice, as both CLIs draw one: `❯ 1. Yes`, `  2) No`. */
const numberedChoiceRow = /^\s*(?:[❯›»>]\s*)?\d+[.)]\s+\S/;

/**
 * `marker` matches the CLI's composer or option-caret row. A numbered row counts on the last such
 * row, beneath it, or above it in the same block, with no blank row between them: Codex's picker
 * leaves its tenth row unnumbered under nine numbered ones. A numbered list quoted higher in the
 * transcript, past a blank row, holds nothing.
 */
export function numberedOptionListBelowMarker(frame: string, marker: RegExp): boolean {
  const rows = frame.split("\n");
  const at = rows.findLastIndex((row) => marker.test(row));
  if (at < 0) return false;
  let top = at;
  while (top > 0 && rows[top - 1]!.trim() !== "") top--;
  return rows.slice(top).some((row) => numberedChoiceRow.test(row));
}
