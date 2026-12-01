/** Native model-window boundaries and control rows (PRD §5.3, C-API-24). */
import { positiveCount } from "../counts.ts";
import { isModelFooter } from "../hints.ts";
import type { ViewportGrammar } from "./types.ts";
export const blankOrRule = /^\s*(?:[─━▔]{3,})?\s*$/;
const foreignRow = /^\s*(?:[❯›»●•⏺↑↓]|\d+[.)]\s)/;

/** A closing hint ends the region, or a known native notice at the physical bottom row. */
export function viewportBody(text: string, grammar: ViewportGrammar, prefix: boolean) {
  const { header, footer: footerPattern } = grammar;
  if (!header.test(text)) return undefined;
  const lines = text.split("\n");
  const start = lines.findLastIndex((line) => header.test(line));
  if (start < 0 || foreignRow.test(lines[start] as string)) return undefined;
  const body = lines.slice(start + 1);
  const footerIndex =
    grammar.wrappedDescriptionColumns === undefined
      ? body.findIndex((line) => footerPattern.test(line))
      : body.findLastIndex((line) => isModelFooter(line, footerPattern));
  const footer = body[footerIndex];
  if (footer === undefined) {
    const edge = body.at(-1);
    if (edge !== undefined && grammar.countedMarkers && grammar.clippedFooter?.test(edge))
      return { lines: body.slice(0, -1), footer: edge, clipped: true };
    return prefix ? { lines: body, footer: "", clipped: false } : undefined;
  }
  if (
    !isModelFooter(footer, footerPattern) ||
    body.slice(footerIndex + 1).some((line) => !blankOrRule.test(line))
  )
    return undefined;
  return { lines: body.slice(0, footerIndex), footer, clipped: false };
}

/** A malformed or misplaced marker is never treated as ordinary dialog prose. */
export function viewportMarker(line: string, grammar: ViewportGrammar) {
  const match = grammar.marker.exec(line);
  if (match === null) return undefined;
  const count = grammar.countedMarkers ? positiveCount(match[2]) : undefined;
  if (grammar.countedMarkers && count === undefined) return undefined;
  return { direction: match[1] as "↑" | "↓", count };
}

export function foreignViewportRow(line: string): boolean {
  return foreignRow.test(line);
}

export function viewportTail(lines: readonly string[]): string[] {
  return lines.filter((line) => !blankOrRule.test(line)).map((line) => line.trim());
}
