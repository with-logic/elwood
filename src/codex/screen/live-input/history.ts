/** Disambiguate width-wrapped prompt history on Codex's live input surface (C-API-76). */
import { hasNativeDialogEvidence } from "../clearance.ts";
import { nextWordExceedsWidth } from "../display-columns.ts";
import { codexWorkingScreen } from "../working.ts";

const wrappedText = /^ {2}\S/;
const toolRow = /^ {4}▸ (?:Running|Ran) \S/;
const cancelledCommand = /^✗ You canceled the request to run \S/;
const numberedPrompt = /^[›»] \d+[.)]\s/;
const choiceInstructions = /^ {2}(?:press enter|enter .*cancel|esc to cancel)\b/i;

/** Return the exclusive end of width-proven prompt wrapping, if the first row wraps. */
function wrappedPromptEnd(
  rows: readonly string[],
  start: number,
  cols: number,
): number | undefined {
  const first = rows[start]!;
  const next = rows[start + 1]!;
  const startsUnnumberedPrompt = /^[›»] \S/.test(first) && !numberedPrompt.test(first);
  if (!(startsUnnumberedPrompt && wrappedText.test(next))) return;
  const word = next.trimStart().split(/\s/, 1)[0]!;
  // Codex leaves one terminal column at the right edge of its prompt cell.
  if (!nextWordExceedsWidth(first.trimEnd(), word, cols - 1)) return;
  let end = start + 2;
  while (wrappedText.test(rows[end] ?? "")) end++;
  return end;
}

/**
 * Blank width-proven wrapped prompt history before native working or shell output.
 * Retain numbered options and dialog fragments. Blanking preserves cursor row offsets.
 */
export function withoutLiveInputHistory(rows: readonly string[], cols: number): readonly string[] {
  let cleaned: string[] | undefined;
  // An active spinner or native shell cell can close a wrapped user prompt before Codex has
  // emitted a reply. Verify the actual width cut and keep every later dialog row intact.
  for (let start = rows.length - 2; start >= 0; start--) {
    const end = wrappedPromptEnd(rows, start, cols);
    if (end === undefined) continue;
    let boundary = end;
    while (boundary < rows.length && rows[boundary]!.trim() === "") boundary++;
    const native = rows[boundary] ?? "";
    // Codex can cancel a tool before it has painted any assistant reply.
    const cancelledTool = cancelledCommand.test(native) && toolRow.test(rows[boundary + 1] ?? "");
    if (!(codexWorkingScreen.test(native) || toolRow.test(native) || cancelledTool)) continue;
    const continuation = rows.slice(start + 1, end);
    const containsDialog = hasNativeDialogEvidence(continuation, true);
    const containsChoiceInstructions = continuation.some((row) => choiceInstructions.test(row));
    if (containsDialog || containsChoiceInstructions) continue;
    cleaned ??= [...rows];
    cleaned.fill("", start, end);
  }
  return cleaned ?? rows;
}
