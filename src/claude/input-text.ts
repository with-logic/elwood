/** Compare Claude composer text for native acceptance and API attribution (C-CLAUDE-25 and C-API-71). */
import { digestPromptChunks } from "../core/input/prompt-digest.ts";

const fullwidthLessThan = String.fromCodePoint(0xff1c);
const tabExpansion = "    ";
/** Feed SHA-256 in blocks and limit a tab-only block to 64 Ki UTF-16 code units after expansion. */
export const claudeDigestChunkCodeUnits = 16 * 1024;

/**
 * Normalize newlines, trailing whitespace and the two forms of Claude's tag escapes.
 * Literal and Claude-inserted `<\\` can produce the same echo, so this form is for comparison.
 * Expand remaining tabs after trimming. The bounded form checks UTF-16 size before expansion.
 */
export function normalizeClaudePastedPayload(text: string): string;
export function normalizeClaudePastedPayload(
  text: string,
  maxNormalizedCodeUnits: number,
): string | undefined;
export function normalizeClaudePastedPayload(
  text: string,
  maxNormalizedCodeUnits?: number,
): string | undefined {
  if (
    maxNormalizedCodeUnits !== undefined &&
    text.length > tabExpansion.length * maxNormalizedCodeUnits
  )
    return undefined;
  const base = normalizeEscapes(text).trimEnd();
  if (maxNormalizedCodeUnits !== undefined) {
    let length = base.length;
    if (length > maxNormalizedCodeUnits) return undefined;
    for (let tab = base.indexOf("\t"); tab >= 0; tab = base.indexOf("\t", tab + 1)) {
      length += tabExpansion.length - 1;
      if (length > maxNormalizedCodeUnits) return undefined;
    }
  }
  return base.replaceAll("\t", tabExpansion);
}

function normalizeEscapes(text: string): string {
  return text.replace(/\r\n?/gu, "\n").replaceAll(fullwidthLessThan, "<").replaceAll("<\\", "<");
}

/** Digest the comparison text while bounding tab expansion to one chunk (C-API-77). */
export function digestClaudePastedPayload(text: string): string {
  // All rewrites preserve whether a trailing code unit is whitespace.
  return digestPromptChunks(expandedChunks(text.trimEnd()));
}

function* expandedChunks(text: string): Generator<string> {
  let start = 0;
  while (start < text.length) {
    let end = start + claudeDigestChunkCodeUnits;
    // LF can finish CRLF, and backslash can finish either form of Claude's less-than escape.
    if (text[end] === "\n" || text[end] === "\\") end++;
    yield normalizeEscapes(text.slice(start, end)).replaceAll("\t", tabExpansion);
    start = end;
  }
}
