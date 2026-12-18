/** Native Codex transcript boundaries above a verified composer (C-API-76, C-TRUST-01). */
import { codexWorkingScreen } from "./working.ts";

// The first row of a native transcript cell: a reply or tool cell (`• `), or the cell Codex 0.172
// draws for a question it asks (`? `; 0.163 drew `• `). The working row shares the bullet but is
// not a cell.
export const startsTranscriptCell = (row: string): boolean =>
  /^[•?] \S/.test(row) && !codexWorkingScreen.test(row);
// Codex 0.177.4 can show an older turn's date before its time on resume.
const collapsedWorkSummary =
  /^▸ Worked for (?:<1s|(?:\d+[hm] )*\d+[hms]) • (?:[A-Z][a-z]{2} \d{1,2} at )?(?:\d{1,2}:\d{2} [AP]M|(?:[01]\d|2[0-3]):[0-5]\d)$/;

/** A collapsed summary separates a completed multiline prompt from its final reply. */
export function completedHistoryBoundary(rows: readonly string[], index: number): boolean {
  const row = rows[index]!;
  if (startsTranscriptCell(row) || /^■ \S/.test(row)) return true;
  // Both blank separators and the following reply must have painted before hiding history.
  if (!collapsedWorkSummary.test(row) || rows[index - 1] !== "" || rows[index + 1] !== "")
    return false;
  let reply = index + 2;
  while (rows[reply] === "") reply++;
  const next = rows[reply] ?? "";
  return next.startsWith("• ") && startsTranscriptCell(next);
}
