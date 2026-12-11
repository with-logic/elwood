/** Disambiguate width-wrapped prompt history on Codex's live input surface (C-API-76). */
import { hasNativeDialogEvidence } from "../clearance.ts";
import { displayColumns } from "../display-columns.ts";
import { codexWorkingScreen } from "../working.ts";

const wrappedText = /^ {2}\S/;
const toolRow = /^ {4}▸ (?:Running|Ran) \S/;
const numberedPrompt = /^[›»] \d+[.)]\s/;
const choiceInstructions = /^ {2}(?:press enter|enter .*cancel|esc to cancel)\b/i;

function wrappedPromptEnd(
  rows: readonly string[],
  start: number,
  cols: number,
): number | undefined {
  const first = rows[start]!;
  const next = rows[start + 1]!;
  if (!(/^[›»] \S/.test(first) && wrappedText.test(next)) || numberedPrompt.test(first)) return;
  const word = next.trimStart().split(/\s/, 1)[0]!;
  if (displayColumns(first.trimEnd()) + 1 + displayColumns(word) <= cols) return;
  let end = start + 2;
  while (wrappedText.test(rows[end] ?? "")) end++;
  return end;
}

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
    if (!(codexWorkingScreen.test(native) || toolRow.test(native))) continue;
    const continuation = rows.slice(start + 1, end);
    if (
      hasNativeDialogEvidence(continuation, true) ||
      continuation.some((row) => choiceInstructions.test(row))
    )
      continue;
    cleaned ??= [...rows];
    cleaned.fill("", start, end);
  }
  return cleaned ?? rows;
}
