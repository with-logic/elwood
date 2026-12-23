/** Native Codex transcript boundaries above a verified composer (C-API-76, C-TRUST-01). */
import { codexWorkingScreen } from "./working.ts";

// The first row of a native transcript cell: a reply or tool cell (`• `), or the cell Codex 0.172
// draws for a question it asks (`? `; 0.163 drew `• `). The working row shares the bullet but is
// not a cell.
export const startsTranscriptCell = (row: string): boolean =>
  /^[•?] \S/.test(row) && !codexWorkingScreen.test(row);
// A one-line notice in the transcript: a symbol at column zero, a space, then text, such as `■ ` on
// an interrupted turn or 0.180's `✔ ` on an approved command. Any symbol counts, except those that
// draw something else: key hints, circled numbers, rules and blocks (U+2300 to U+259F), the
// `▸ ` summary, and the `◦ ` and Braille marks of running work.
const noticeRow = /^(?![\u2300-\u259f\u2800-\u28ff▸◦])\p{So} \S/u;
// Codex 0.177.4 can show an older turn's date before its time on resume.
const collapsedWorkSummary =
  /^▸ Worked for (?:<1s|(?:\d+[hm] )*\d+[hms]) • (?:[A-Z][a-z]{2} \d{1,2} at )?(?:\d{1,2}:\d{2} [AP]M|(?:[01]\d|2[0-3]):[0-5]\d)$/;

/** A reply, a notice, or a collapsed summary above either one ends a completed multiline prompt. */
export function completedHistoryBoundary(rows: readonly string[], index: number): boolean {
  const row = rows[index]!;
  if (startsTranscriptCell(row) || noticeRow.test(row)) return true;
  // Both blank separators and the following cell must have painted before hiding history.
  if (!collapsedWorkSummary.test(row) || rows[index - 1] !== "" || rows[index + 1] !== "")
    return false;
  let following = index + 2;
  while (rows[following] === "") following++;
  const next = rows[following] ?? "";
  return noticeRow.test(next) || (next.startsWith("• ") && startsTranscriptCell(next));
}
