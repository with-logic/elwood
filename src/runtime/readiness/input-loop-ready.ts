/**
 * Native input-loop readiness (PRD §5.3, C-API-28): once the CLI's own bracketed-paste enable
 * and 500 ms of quiet output accept a frame, the composer's structure stands in for its
 * recognized wording, outside the CLI's dialogs, pre-input screens and declined menus. The first
 * frame proved that way warns once. Every startup check reads this, so the native signal decides
 * for the deadline, the backstop and the write hold alike.
 */
type FrameTest = (frame: string, cols?: number) => boolean;

export type NativeComposerEvidence = {
  readonly configured: FrameTest;
  readonly inputLoopComposer: FrameTest;
  readonly inputLoopHold?: FrameTest | undefined;
  readonly preInputScreen: FrameTest;
  readonly automatedPrompt?: FrameTest | undefined;
};

export function nativeComposerCheck(
  evidence: NativeComposerEvidence,
  accepts: (frame: string) => boolean,
  warnOnce: () => void,
): FrameTest {
  const { configured, inputLoopComposer, inputLoopHold, preInputScreen, automatedPrompt } =
    evidence;
  const held = (frame: string, cols?: number) =>
    inputLoopHold?.(frame, cols) || preInputScreen(frame, cols) || automatedPrompt?.(frame, cols);
  let warned = false;
  return (frame, cols) => {
    if (configured(frame, cols)) return true;
    if (!(accepts(frame) && inputLoopComposer(frame, cols)) || held(frame, cols)) return false;
    if (!warned) warnOnce();
    warned = true;
    return true;
  };
}
