/**
 * A startup denylist: the screens where a key picks an option with effects outside the session,
 * so queued input never drains onto them (PRD §5.4, C-ATTN-14). Its phrases match the frame's
 * text with box borders and every run of whitespace read as one space, so a phrase a narrow pane
 * wraps still matches. The matcher only finds a phrase, so it is true under a transcript that
 * quotes one too; the readiness gate tells the two apart, as no listed screen draws a configured
 * composer.
 */

export function createStartupDenylistMatcher(
  phrases: readonly string[],
): (frame: string) => boolean {
  const pattern = new RegExp(phrases.join("|"));
  // The readiness gate reads each frame twice before readiness; the second read reuses this.
  let last: { readonly frame: string; readonly listed: boolean } | undefined;
  return (frame) => {
    if (last?.frame !== frame) {
      last = { frame, listed: pattern.test(frame.replace(/[│┃]/g, " ").replace(/\s+/g, " ")) };
    }
    return last.listed;
  };
}
