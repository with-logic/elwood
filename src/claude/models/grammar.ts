/** Claude's native model windows, disclosures, and effort controls (PRD §5.3, C-API-24/55). */
import { claudeModelPickerHeader } from "../../core/models/rows.ts";
import { viewportTail } from "../../core/models/viewport/syntax.ts";
import type { ViewportGrammar } from "../../core/models/viewport/types.ts";
import { type ClaudeReasoningEffort, claudeReasoningEfforts } from "../../core/reasoning-effort.ts";

import { claudeModelSelector, claudeModelVersionPattern } from "./selector.ts";

/** Claude's closing hint, matched in hint clauses only. */
export const claudeModelFooter = /\besc to cancel\b/i;
/**
 * Every clause of Claude's model-picker hint row, compared ignoring case (Claude 2.1.341 draws
 * the row in lower case and opens it with `↑/↓ to navigate`). Claude's question dialog
 * (`Enter to select · ↑/↓ to navigate · Esc to cancel`) does not read as its picker.
 */
const claudeHintClauses: readonly string[] = [
  "↑/↓ to navigate",
  "←/→ to adjust",
  "s to use this session only",
  "enter to save",
  "enter to set as default",
  "enter to expand",
  "enter to collapse",
  "esc to cancel",
];
const isClaudeHintClause = (clause: string) => claudeHintClauses.includes(clause.toLowerCase());

// The highlighted model owns this control; High's glyph is otherwise an agent-reply bullet.
// The exhaustive map and canonical tuple keep full rows and painting prefixes in sync.
const effortLabels = {
  low: "○ Low effort",
  medium: "◐ Medium effort",
  high: "● High effort",
  xhigh: "◉ xHigh effort",
  max: "◈ Max effort",
} as const satisfies Readonly<Record<ClaudeReasoningEffort, string>>;
const efforts = claudeReasoningEfforts.map((effort) => effortLabels[effort]);
const controlRow = new RegExp(
  `^\\s*(?:(?:${efforts.join("|")})(?: \\(default\\))?(?: ←/→ to adjust)?|○ Effort not supported for \\S.*)\\s*$`,
  "i",
);
/** The target row’s displayed effort inside a validated /model picker. */
export function pickerEffort(text: string): ClaudeReasoningEffort | undefined {
  const region = text.slice(Math.max(0, text.lastIndexOf("Select model")));
  const row = region
    .split("\n")
    .findLast((line) => controlRow.test(line))
    ?.trim()
    .toLowerCase();
  return claudeReasoningEfforts.find((level) => row?.startsWith(effortLabels[level].toLowerCase()));
}

const effortPrefixes = efforts.flatMap((effort) => [
  effort,
  `${effort} (default)`,
  `${effort} ←/→ to adjust`,
  `${effort} (default) ←/→ to adjust`,
]);
const maxEffortWarning =
  "May use excessive tokens resulting in long response times or overthinking. Use sparingly for the hardest tasks.";
// Claude 2.1.333 reserves this row even when the pane clips the key hints below it. It names the
// current model as capitalized words and a version, dotted or not: `(Opus 5.5)`, `(Fable 5.2)`,
// `(Opus 5)` (2.1.341). The family is left open; the sentence around it is fixed.
const fastModeNotice = new RegExp(
  String.raw`^\s*Use /fast to turn on fast mode \((?:[A-Z][a-z]+ )+${claudeModelVersionPattern}\)\.\s*$`,
);
const paddedDownArrow = / {2,}↓$/;
/** A hint row still painting: whole clauses of Claude's, then the start of one more. */
const hintPrefix = (line: string) => {
  const clauses = line
    .toLowerCase()
    .split("·")
    .map((clause) => clause.trim());
  return clauses.every((clause, index) =>
    index < clauses.length - 1
      ? claudeHintClauses.includes(clause)
      : claudeHintClauses.some((complete) => complete.startsWith(clause)),
  );
};

export const claudeViewportGrammar: ViewportGrammar = {
  agent: "claude",
  selector: claudeModelSelector,
  header: claudeModelPickerHeader,
  footer: claudeModelFooter,
  isFooterClause: isClaudeHintClause,
  clippedFooter: fastModeNotice,
  controlRow,
  // Older Claude attaches the arrows to numbered rows and counts hidden model rows below.
  scroll: { above: /^\s*↑/, below: /^\s*↓/, overflow: /^\s*…\s*\+(?<hidden>\d+) models?\s*$/ },
  marker: /^\s*([↑↓]) (\d+) more\s*$/,
  countedMarkers: true,
  partialMarker: /^\s*([↑↓])(?:\s+\d+(?:\s+(\S*))?)?\s*$/,
  markerSuffix: "more",
  disclosure: {
    row: /^\s*(❯|›)?\s*([▸▾])\s+More models\s*$/,
    partial: /^\s*(?:❯|›)?\s*[▸▾]\s*(.*)$/,
    label: "More models",
  },
  validTail: (lines, footer, selectedDisclosureExpanded) => {
    const tail = viewportTail(lines);
    const clipped = fastModeNotice.test(footer);
    const last = tail.at(-1);
    if (!clipped && last !== undefined && fastModeNotice.test(last)) tail.pop();
    if (selectedDisclosureExpanded !== undefined)
      return (
        tail.length === 0 &&
        (clipped ||
          new RegExp(
            `\\bEnter to ${selectedDisclosureExpanded ? "collapse" : "expand"}\\b`,
            "i",
          ).test(footer))
      );
    const first = tail[0];
    return (
      first !== undefined &&
      controlRow.test(first) &&
      (tail.length === 1 || tail.slice(1).join(" ") === maxEffortWarning)
    );
  },
  prefixTail: (lines) => {
    const tail = viewportTail(lines);
    const hint = tail.at(-1);
    if (hint !== undefined && hintPrefix(hint)) {
      tail.pop();
      // Since 2.1.333 the fast-mode notice sits between the controls and the hints.
      const notice = tail.at(-1);
      if (notice !== undefined && fastModeNotice.test(notice)) tail.pop();
    }
    const first = tail[0];
    if (first === undefined) return true;
    if (
      !(
        controlRow.test(first.replace(paddedDownArrow, "")) ||
        effortPrefixes.some((complete) => complete.startsWith(first))
      )
    )
      return false;
    return maxEffortWarning.startsWith(tail.slice(1).join(" "));
  },
};

/** Cleanup can recognize a changed shortcut description when Claude still names a
 * model-specific action and the Escape binding. The surrounding window must pass
 * the same position, count, tail and bottom-of-screen checks as before (C-ATTN-15).
 */
export const claudeCleanupGrammar: ViewportGrammar = {
  ...claudeViewportGrammar,
  footer:
    /(?:^|[·•])\s*(?:s to use this session only|enter to (?:expand|collapse))\s*[·•](?:.*[·•])?\s*esc to cancel\s*$/i,
  isFooterClause: (clause) =>
    isClaudeHintClause(clause) ||
    /^(?:↑\/↓|←\/→|enter|s) (?:to )?[a-z]+(?: [a-z]+)*$/i.test(clause),
};
