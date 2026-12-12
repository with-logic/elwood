/**
 * A startup denylist: the screens where a key picks an option with effects outside the session,
 * so queued input never drains onto them (PRD §5.4, C-ATTN-14). Each entry is a regular-expression
 * source, matched regardless of letter case, with box borders and every run of whitespace read as
 * one space, so a phrase a narrow pane wraps still matches; escape any literal punctuation in
 * it. The matcher only finds a phrase, so it is true under a transcript that quotes one too; the
 * readiness gate tells the two apart, as no listed screen draws a configured composer.
 */

import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { softWrappedLiveText } from "../../terminal/snapshot.ts";

const denylistText = (text: string) => text.replace(/[│┃]/g, " ").replace(/\s+/g, " ");

export function createStartupDenylistMatcher(
  phrasePatterns: readonly string[],
): (frame: string) => boolean {
  const pattern = new RegExp(phrasePatterns.join("|"), "i");
  return (frame) => pattern.test(denylistText(frame));
}

/** Re-read soft-wrap metadata only for a possible protected-screen label in the cached frame. */
export function createWrappedScreenMatcher(phrases: readonly string[]) {
  const matches = createStartupDenylistMatcher(phrases);
  const withoutSpacing = (text: string) => text.replace(/[│┃\s]+/g, "");
  // Soft wraps change row breaks and padding, never the non-spacing characters.
  const candidate = new RegExp(phrases.map(withoutSpacing).join("|"), "i");
  return (frame: string, terminal?: ElwoodTerminal): boolean =>
    matches(frame) ||
    (terminal !== undefined &&
      candidate.test(withoutSpacing(frame)) &&
      matches(softWrappedLiveText(terminal.xterm)));
}

/**
 * A frame, split at the visible input cursor, with Elwood's own staged input left out, so a
 * message that quotes a listed phrase is no listed screen (C-API-76). `echo` is that input as the
 * matcher reads it (`stagedEcho`). The CLI echoes it in its composer before its Enter, so it is
 * left out only when the text before the cursor ends with it as a whole word. Otherwise the
 * result is `undefined` and the caller matches the whole frame, so a listed screen whose phrase
 * is the staged text still matches when that text is not right before the cursor.
 */
export function withoutStagedEcho(
  beforeCursor: string,
  afterCursor: string,
  echo: string,
): string | undefined {
  const upToCursor = denylistText(beforeCursor).trimEnd();
  if (echo === "" || !upToCursor.endsWith(echo)) return undefined;
  const before = upToCursor.slice(0, upToCursor.length - echo.length);
  return /(^|\s)$/.test(before) ? `${before} ${afterCursor}` : undefined;
}

/** Staged input as the matcher reads it, for `withoutStagedEcho`: normalize it once per text. */
export const stagedEcho = (staged: string) => denylistText(staged).trim();
