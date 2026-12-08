/**
 * A startup refusal list: the screens where a key picks an option outside the session, so they
 * hold readiness and held writes on every path (PRD §5.4, C-ATTN-14). Its phrases match the text
 * of the frame outside the transcript, with box borders and every run of whitespace read as one
 * space: a phrase a narrow pane wraps still matches, and a reply or prompt that quotes one does
 * not.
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
