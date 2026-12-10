/** Codex's uncounted native model windows and closing hints (PRD §5.7, C-API-24/55). */
import { matchesFooter } from "../../core/footer-text.ts";
import { viewportTail } from "../../core/models/viewport/syntax.ts";
import type { ViewportGrammar } from "../../core/models/viewport/types.ts";
import { displayColumns } from "../screen/display-columns.ts";

const selectHint = "enter select · esc back";
/** Codex's closing hint, matched in hint clauses only. */
export const codexModelFooter = /\besc (?:to go )?back\b/i;
// Codex's clauses (0.154.0 to 0.175.0). It still accepts Claude's older ones, as it always has.
const codexHintClause =
  /^(?:esc (?:to cancel|(?:to go )?back)|enter (?:(?:to )?(?:confirm|save|select|expand|collapse)|to set as default|default)|s (?:to use this session only|session)|←\/→ to adjust|press enter to confirm or esc to go back)$/i;
/** Whether one clause of a Codex model dialog's closing hint row is one Codex draws. */
export const isCodexHintClause = (clause: string): boolean => codexHintClause.test(clause);

export const codexViewportGrammar: ViewportGrammar = {
  agent: "codex",
  // The title and hint are at the picker margin, unlike wrapped description text.
  header: /^ {0,2}Select Model and Effort[ \t]*$/m,
  footer: new RegExp(String.raw`^ {0,2}(?=\S).*${codexModelFooter.source}`, codexModelFooter.flags),
  isFooterClause: isCodexHintClause,
  marker: /^\s*([↑↓])\s*$/,
  countedMarkers: false,
  // Codex 0.172.0 draws later rows without a number; older pickers still number them.
  inferUnnumberedRowsAfter: 9,
  wrappedDescriptionColumns: displayColumns,
  isViewportClosingHint: (footer) => matchesFooter(footer, selectHint),
  partialMarker: /^\s*([↑↓])(?:\s+\d+(?:\s+(\S*))?)?\s*$/,
  markerSuffix: "more",
  validTail: (lines) => viewportTail(lines).length === 0,
  prefixTail: (lines) => {
    const tail = viewportTail(lines);
    const first = tail[0];
    return first === undefined || (tail.length === 1 && selectHint.startsWith(first.toLowerCase()));
  },
};
