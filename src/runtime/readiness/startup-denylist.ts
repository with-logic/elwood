/**
 * A startup denylist: the screens where a key picks an option with effects outside the session,
 * so queued input never drains onto them (PRD §5.4, C-ATTN-14). Its phrases match the frame's
 * text with box borders and every run of whitespace read as one space, so a phrase a narrow pane
 * wraps still matches. The readiness gate, not this matcher, tells a listed screen from a
 * transcript that quotes one: no listed screen draws a configured composer.
 */

export function createStartupDenylistMatcher(phrases: RegExp): (frame: string) => boolean {
  // A `g` or `y` flag would carry `lastIndex` between frames, so one screen could alternate.
  const pattern = new RegExp(phrases.source, phrases.flags.replace(/[gy]/g, ""));
  return (frame) => pattern.test(frame.replace(/[│┃]/g, " ").replace(/\s+/g, " "));
}
