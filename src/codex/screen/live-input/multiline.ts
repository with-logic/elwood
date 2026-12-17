/** Verify Codex 0.178.0's single-space blank rows against a pending paste (§5.3, C-API-76). */
import { nextWordExceedsWidth } from "../display-columns.ts";

function continuation(rest: string, previous: string, row: string, cols: number) {
  if (row !== " " && !row.startsWith("  ")) return undefined;
  // Codex hides spaces at the end of a line. Ignore them only at a real line break.
  const newline = /^[ \t]*(?:\r\n?|\n)/.exec(rest);
  if (newline) return rest.slice(newline[0].length);
  // The composer reserves the rightmost column and can split a long token.
  const word = row.slice(2).split(/\s/, 1)[0];
  if (!(word && nextWordExceedsWidth(previous, word, cols - 1))) return undefined;
  return rest.startsWith(" ") ? rest.slice(1) : rest;
}

export function matchesMultilineDraft(
  rows: readonly string[],
  payload: string | undefined,
  cols: number,
): boolean {
  if (!(payload && rows.includes(" "))) return false;
  let rest = payload;
  for (const [index, row] of rows.entries()) {
    if (index > 0) {
      const next = continuation(rest, rows[index - 1]!, row, cols);
      if (next === undefined) return false;
      rest = next;
    }
    const text = row.slice(2);
    if (rest.slice(0, text.length).replaceAll("\t", " ") !== text) return false;
    rest = rest.slice(text.length);
  }
  return rest === "";
}
