/**
 * A startup refusal list: the screens where a key picks an option outside the session, so the
 * backstop's release never falls on them (PRD §5.4, C-API-76). Its phrases match the frame's text
 * outside the transcript, with box borders and every run of whitespace read as one space: a phrase
 * a narrow pane wraps still matches, and a reply or prompt that quotes one does not.
 */

/** Blanks a frame's transcript rows: replies and prompt history, which can quote any phrase. */
export type TranscriptFilter = (rows: readonly string[]) => readonly string[];

export function createStartupRefusal(
  phrases: RegExp,
  outsideTranscript: TranscriptFilter,
): (frame: string) => boolean {
  return (frame) =>
    phrases.test(
      outsideTranscript(frame.split("\n")).join(" ").replace(/[│┃]/g, " ").replace(/\s+/g, " "),
    );
}
