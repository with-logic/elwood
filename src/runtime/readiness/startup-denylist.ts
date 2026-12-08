/**
 * A startup denylist: the screens where a key picks an option with effects outside the session,
 * so queued input never drains onto them (PRD §5.4, C-ATTN-14). Each entry is a regular-expression
 * source, matched against the frame's text with box borders and every run of whitespace read as
 * one space, so a phrase a narrow pane wraps still matches; escape any literal punctuation in
 * it. The matcher only finds a phrase, so it is true under a transcript that quotes one too; the
 * readiness gate tells the two apart, as no listed screen draws a configured composer.
 */

export function createStartupDenylistMatcher(
  phrasePatterns: readonly string[],
): (frame: string) => boolean {
  const pattern = new RegExp(phrasePatterns.join("|"));
  return (frame) => pattern.test(frame.replace(/[│┃]/g, " ").replace(/\s+/g, " "));
}
