/** Codex's uncounted native model windows and closing hints (PRD §5.7, C-API-24/55). */
import { codexModelFooter } from "../../core/models/hints.ts";
import { viewportTail } from "../../core/models/viewport/syntax.ts";
import type { ViewportGrammar } from "../../core/models/viewport/types.ts";
import { displayColumns } from "../screen/display-columns.ts";

const selectHint = "enter select · esc back";

export const codexViewportGrammar: ViewportGrammar = {
  agent: "codex",
  // The title and hint are at the picker margin, unlike wrapped description text.
  header: /^ {0,2}Select Model and Effort[ \t]*$/m,
  footer: new RegExp(String.raw`^ {0,2}(?=\S).*${codexModelFooter.source}`, codexModelFooter.flags),
  marker: /^\s*([↑↓])\s*$/,
  countedMarkers: false,
  // Codex 0.172.0 draws later rows without a number; older pickers still number them.
  inferUnnumberedRowsAfter: 9,
  wrappedDescriptionColumns: displayColumns,
  isViewportClosingHint: (footer) => footer.trim().toLowerCase() === selectHint,
  partialMarker: /^\s*([↑↓])(?:\s+\d+(?:\s+(\S*))?)?\s*$/,
  markerSuffix: "more",
  validTail: (lines) => viewportTail(lines).length === 0,
  prefixTail: (lines) => {
    const tail = viewportTail(lines);
    const first = tail[0];
    return first === undefined || (tail.length === 1 && selectHint.startsWith(first.toLowerCase()));
  },
};
