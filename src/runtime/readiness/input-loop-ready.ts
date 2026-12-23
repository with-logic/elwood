/**
 * Native input-loop readiness (PRD §5.3, C-API-28): once the CLI's own bracketed-paste enable
 * and 500 ms of quiet output accept a frame, the composer's structure stands in for its
 * recognized wording, outside the CLI's dialogs, pre-input screens and declined menus. The first
 * frame proved that way warns once. Only the native readiness mark reads this: the resume
 * composer, deadline, backstop and pre-ready write hold need the recognized configured composer.
 */
type FrameTest = (frame: string, cols?: number) => boolean;

export type NativeComposerEvidence = {
  readonly configured: FrameTest;
  readonly inputLoopComposer: FrameTest;
  readonly inputLoopHold?: FrameTest | undefined;
  readonly preInputScreen: FrameTest;
  readonly automatedPrompt?: FrameTest | undefined;
  /** The quiet native signal accepts this settled frame. */
  readonly accepts: (frame: string) => boolean;
  /** Called once, the first time only the native signal proves a frame. */
  readonly warn: () => void;
};

export function nativeComposerCheck(evidence: NativeComposerEvidence): FrameTest {
  const { configured, inputLoopComposer, inputLoopHold, preInputScreen, automatedPrompt } =
    evidence;
  const { accepts, warn } = evidence;
  const held = (frame: string, cols?: number) =>
    inputLoopHold?.(frame, cols) || preInputScreen(frame, cols) || automatedPrompt?.(frame, cols);
  let warned = false;
  return (frame, cols) => {
    if (configured(frame, cols)) return true;
    if (!(accepts(frame) && inputLoopComposer(frame, cols)) || held(frame, cols)) return false;
    if (!warned) warn();
    warned = true;
    return true;
  };
}
