/** Verify the one-space blank rows of Codex 0.175 and 0.178 against a pending paste (§5.3, C-API-76). */
import { displayColumns, nextWordExceedsWidth } from "../display-columns.ts";

function continuation(rest: string, previous: string, row: string, cols: number) {
  // Codex hides spaces at the end of a line. Ignore them only at a real line break.
  const newline = /^[ \t]*(?:\r\n?|\n)/.exec(rest);
  if (newline) return rest.slice(newline[0].length);
  // The composer reserves the rightmost column and can split a long token.
  const word = row.slice(2).split(/\s/, 1)[0];
  if (!word) return undefined;
  if (rest.startsWith(" "))
    return nextWordExceedsWidth(previous, word, cols - 1) ? rest.slice(1) : undefined;
  return displayColumns(previous) + displayColumns(String.fromCodePoint(word.codePointAt(0)!)) >
    cols - 1
    ? rest
    : undefined;
}

export function matchesRenderedDraft(
  rows: readonly string[],
  payload: string,
  cols: number,
): boolean {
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

export const hasSingleSpaceRow = (draft: string) => /(?:^|\n) (?:\n|$)/.test(draft);

/** Match the full visible input, including ordinary single-line drafts. */
export function matchesCapturedDraft(
  draft: string | undefined,
  payload: string,
  cols: number,
  marker?: string,
) {
  return (
    draft !== undefined &&
    (draft.slice(2) === marker || matchesRenderedDraft(draft.split("\n"), payload, cols))
  );
}

/** Cache only the rendered rows. Each writer must supply its own text for blank rows. */
export function verifiedDraft(
  draft: string | undefined,
  payload: string | undefined,
  cols: number,
) {
  if (!(draft && hasSingleSpaceRow(draft))) return draft;
  return payload && matchesRenderedDraft(draft.split("\n"), payload, cols) ? draft : undefined;
}
