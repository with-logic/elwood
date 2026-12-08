/** Native Codex working markers (PRD §5.3, C-TURN-01, C-CODEX-29). */
import { codexStreamingHintRow } from "./footer.ts";

export const codexWorkingTitle = /^[⠀-⣿]\s/;
// Native 0.163.0 pulses between • and ◦ while retaining its elapsed-time interrupt hint.
export const codexWorkingScreen =
  /^[•◦] [^\n]+ \((?:\d+s|\d+m \d{2}s|\d+h \d{2}m \d{2}s) • esc to interrupt\)(?: · [^\n]+)?$/im;

/**
 * Whether the last non-blank row is Codex 0.174's streaming hint. While a reply streams, Codex
 * draws no working row: its hint row, the last row it draws, says `esc to interrupt` instead.
 * The same words higher up, such as a reply quoting them, are no working token.
 */
export function codexStreamingHintIsLastRow(frameRows: readonly string[]): boolean {
  return codexStreamingHintRow(frameRows.findLast((row) => row.trim() !== "") ?? "");
}

/** The same check on a frame's text, which reads its last row without splitting every row. */
export function codexStreamingHintEndsFrame(text: string): boolean {
  const end = text.trimEnd();
  return codexStreamingHintRow(end.slice(end.lastIndexOf("\n") + 1));
}
