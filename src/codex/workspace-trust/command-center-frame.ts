/**
 * Recognize Codex's Agent Command Center, where Back on its Folder access prompt leads, as a
 * workspace-trust answer destination (PRD §5.13, C-ATTN-07). Codex 0.174.0 and 0.175.0 draw it
 * three ways by width: titled `Agent command center  Group: <grouping>` at 70 columns, titled
 * `Command Center  by <grouping>` at 40, and, from 100 columns, with that second title in a left
 * pane beside a session preview, split by a `│` border (`docs/cli-behavior.md`).
 */
import type { TerminalSnapshot } from "../../terminal/headless.ts";

const heading =
  /^ {2}(?:Agent command center {2}Group:|Command Center {2}by) (?:Project|Directory|Status|Model)(?: |$)/;
const filters = /^ {2,}All \d+ {2,}Needs you \d+(?: |$)/;
const paneBorder = "│";

/**
 * The header's title, filter and divider rows, and the width they fill: the whole terminal, or
 * the split view's left pane, whose border sits in the same column on all three rows.
 */
function header(
  frame: TerminalSnapshot,
): { readonly rows: readonly string[]; readonly width: number } | undefined {
  const rows = frame.lines.slice(0, 3);
  // The border's index is also the pane's width.
  const borderIndex = rows[0]?.indexOf(paneBorder) ?? -1;
  if (borderIndex === -1) return { rows, width: frame.cols };
  if (!rows.every((row) => row[borderIndex] === paneBorder)) return undefined;
  return { rows: rows.map((row) => row.slice(0, borderIndex)), width: borderIndex };
}

/** The fixed title, filter counts and a divider across the pane identify the native picker. */
export function isCodexAgentCommandCenter(frame: TerminalSnapshot): boolean {
  const found = header(frame);
  if (found === undefined) return false;
  const [title = "", tabs = "", divider = ""] = found.rows;
  const rule = divider.trimEnd();
  return (
    heading.test(title) &&
    filters.test(tabs) &&
    rule.length === found.width - 2 &&
    /^ {2}─+$/.test(rule)
  );
}
