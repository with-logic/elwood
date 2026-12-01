/** Shared complete/prefix reads of a native model block; prefixes carry no write authority (C-API-24/55). */
import { ViewportBlock } from "./block.ts";
import { viewportBody } from "./syntax.ts";
import type { ViewportGrammar } from "./types.ts";

export function readViewport(text: string, grammar: ViewportGrammar, prefix = false) {
  const body = viewportBody(text, grammar, prefix);
  if (body === undefined) return undefined;
  const block = new ViewportBlock(grammar, prefix);
  if (!body.lines.every((line) => block.accept(line))) return undefined;
  const { rows, items, cursorOptionIndex, cursorItemIndex, above, below, tail } = block;
  const selected = items[cursorItemIndex];
  const selectedDisclosureExpanded =
    selected?.kind === "disclosure" ? selected.expanded : undefined;
  const modern =
    above ||
    below ||
    block.nativePartial ||
    block.hasWrappedDescription ||
    // A resize can unwrap every description while a navigation step is in flight.
    grammar.isViewportClosingHint?.(body.footer) === true ||
    items.some((item) => item.kind === "disclosure") ||
    tail.some((line) => grammar.controlRow?.test(line.trim()) === true);
  const first = rows[0];
  const offset =
    !grammar.countedMarkers && above && first !== undefined
      ? first.absoluteRowNumber - 1
      : block.offset;
  const parsed = {
    rows,
    options: rows.map((row) => row.option),
    cursorOptionIndex,
    hiddenRowCountBelow: 0,
  };
  return {
    parsed,
    block,
    footer: body.footer,
    clipped: body.clipped,
    modern,
    offset,
    selectedDisclosureExpanded,
  };
}

export type ViewportRead = NonNullable<ReturnType<typeof readViewport>>;

/**
 * Ordinary windows need two model rows or a counted scroll marker. A clipped closing hint
 * also needs a selected item and, for an expanded disclosure, visible or counted items after it.
 */
export function windowVouched(read: ViewportRead, grammar: ViewportGrammar): boolean {
  const { above, below, cursorItemIndex, items } = read.block;
  const hasCountedMarker = grammar.countedMarkers && (above || below);
  if (read.clipped) {
    const hasSelectedItem = cursorItemIndex >= 0;
    const hasVisibleItemAfterCursor = cursorItemIndex < items.length - 1;
    // The expansion glyph can paint before its rows or count, leaving the old collapsed total.
    const hasExpandedDisclosureEvidence =
      read.selectedDisclosureExpanded !== true || below || hasVisibleItemAfterCursor;
    return hasCountedMarker && hasSelectedItem && hasExpandedDisclosureEvidence;
  }
  return read.parsed.rows.length >= 2 || hasCountedMarker;
}
