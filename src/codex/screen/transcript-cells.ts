/** Native Codex transcript boundaries above a verified composer (C-API-76, C-TRUST-01). */
import { codexWorkingScreen } from "./working.ts";

// The first row of a native transcript cell: a reply or tool cell (`• `), or the cell Codex 0.172
// draws for a question it asks (`? `; 0.163 drew `• `). The working row shares the bullet but is
// not a cell.
export const startsTranscriptCell = (row: string): boolean =>
  /^[•?] \S/.test(row) && !codexWorkingScreen.test(row);
// A one-line notice, such as `■ ` on an interrupted turn or 0.180's `✔ ` on an approved command. Any
// Unicode Other Symbol or `ℹ` starts one, also in its emoji form, except those Codex could draw for
// something else: arrows and keys (U+2190 to U+23FF), rules and blocks (U+2500 to U+259F), Braille
// spinners, the `▸ ` summary and `◦ ` on running work.
const noticeRow = /^(?![\u2190-\u23ff\u2500-\u259f\u2800-\u28ff▸◦])[\p{So}ℹ]\ufe0f? \S/u;
// Codex 0.177.4 can show an older turn's date before its time on resume.
const collapsedWorkSummary =
  /^▸ Worked for (?:<1s|(?:\d+[hm] )*\d+[hms]) • (?:[A-Z][a-z]{2} \d{1,2} at )?(?:\d{1,2}:\d{2} [AP]M|(?:[01]\d|2[0-3]):[0-5]\d)$/;

/** A transcript cell or a notice ends a completed multiline prompt. So does a collapsed summary with
 * a blank row on each side, once the next row with text is a notice or a `• ` cell. */
export function completedHistoryBoundary(rows: readonly string[], index: number): boolean {
  const row = rows[index]!;
  if (startsTranscriptCell(row) || noticeRow.test(row)) return true;
  // Both blank rows and the row after them must have painted before hiding history.
  if (!collapsedWorkSummary.test(row) || rows[index - 1] !== "" || rows[index + 1] !== "")
    return false;
  let following = index + 2;
  while (rows[following] === "") following++;
  const next = rows[following] ?? "";
  return noticeRow.test(next) || (next.startsWith("• ") && startsTranscriptCell(next));
}
