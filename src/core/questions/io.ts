/** Private native-frame and guarded-I/O contract (PRD §4.1). */
import type { TerminalSnapshot } from "../../terminal/headless.ts";

export type QuestionFrame = TerminalSnapshot & {
  /** Zero-based cursor row in the captured terminal rows. */
  readonly cursorRow: number;
  /** Live completed frames supply visibility; partial/older captures may omit it.
   * Unknown visibility never proves that a composer is clear. */
  readonly cursorVisible?: boolean;
  /** Native cursor-cell style and prefix, captured with the completed snapshot. */
  readonly cursorCellDimmed?: boolean;
  readonly cursorLineBefore?: string;
};
/** "opens" only opens the queued panel. "submits" marks the submitting key. */
export type QuestionWriteEffect = "opens" | "submits";

export type QuestionIo = {
  readonly signal: AbortSignal;
  frame(): QuestionFrame | undefined;
  /** Recheck the predicate after completed renders or resize; abort rejects.
   * After a write, require completed output progress before accepting a frame. */
  wait(test: (frame: QuestionFrame) => boolean): Promise<QuestionFrame>;
  /** Await only the send; callers must wait between state-changing writes.
   * onDispatch runs after live/frame guards, immediately before physical send.
   * A request can be retried if only the opening key was sent and the request is still live.
   * The opening guard holds until that write settles and a fresh native frame or a correlated
   * native close resolves the uncertainty. The retry verifies the target menu separately. */
  write(
    input: string,
    matchesBeforeWrite: (frame: QuestionFrame) => boolean,
    onDispatch?: () => void,
    effect?: QuestionWriteEffect,
  ): Promise<void>;
};
