/** Find Claude's questionnaire footer, which a narrow pane wraps over rows (PRD §5.10, C-QUESTION-03). */

// In any letter case (C-TRUST-03): Claude 2.1.341 lowercased its trust and picker footers.
const questionFooter = /^Enter to select · .+ · Esc to cancel$/i;
/** At 60 columns Claude 2.1.332 wraps the footer over two rows; allow one more for narrower panes. */
const maxFooterRows = 3;

/** Index of the longest recognized footer ending on this row, or -1. */
export function questionFooterStart(
  lines: readonly string[],
  end: number,
  indent: string,
  pattern: RegExp,
): number {
  let joined = "";
  let match = -1;
  for (let start = end; start > end - maxFooterRows && start >= 0; start--) {
    const line = lines[start]!;
    if (!line.startsWith(indent)) break;
    const row = line.slice(indent.length);
    if (/^\s/.test(row)) break;
    joined = start === end ? row.trimEnd() : `${row.trimEnd()} ${joined}`;
    if (pattern.test(joined)) match = start;
  }
  return match;
}

/** Tabbed footers start in column zero; blank residue can follow the last word. */
export function claudeQuestionFooterEnd(lines: readonly string[]): number {
  return lines.findLastIndex(
    (line, end) =>
      /cancel *$/i.test(line) && questionFooterStart(lines, end, "", questionFooter) >= 0,
  );
}
