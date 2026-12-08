/**
 * From the initial-readiness backstop, held input goes to the first frame with visible text that
 * shows no recognized hold: a recognized dialog or trust prompt, startup automation, visible work,
 * a screen the CLI draws before its input loop is live, a wait of the adapter's own, or a screen
 * on the startup refusal list. A screen a late startup gate can still replace takes it only from
 * the default backstop, and raw caller input re-arms it. Until the CLI shows work or its
 * configured composer a refused screen still holds, and once a hold clears the next frame without
 * one takes the release again. Implements PRD §5.3 and §5.4 (C-API-76).
 */
import type { StatusEvidenceKind } from "../status-evidence.ts";
import type { ComposerReadyFacts } from "./initial-ready.ts";
import type { StartupScreenEvidence } from "./unrecognized-startup.ts";

type FrameTest = (frame: string, cols?: number) => boolean;
/** The status decisions the release brings, named with a content-free cause. */
const releaseKinds: ReadonlySet<StatusEvidenceKind> = new Set([
  "initial_ready",
  "blocking_prompt_cleared",
]);
const releaseCause = "the readiness backstop released held input";
type Frame = { readonly text: string; readonly cols?: number | undefined };

/** What an adapter knows about the screens the release must not fall on. */
export type BackstopReleaseEvidence = Pick<StartupScreenEvidence, "configured"> & {
  /** A screen on the startup refusal list: a key there picks an option outside the session. */
  readonly refusedStartupScreen: FrameTest;
  /** A wait of the adapter's own, such as Codex's footer before its requested effort. */
  readonly ownStartupHold: FrameTest;
  /** A screen the CLI draws before its input loop is live: a boot frame or resume placeholder. */
  readonly preInputScreen: FrameTest;
  /** A screen a late startup gate can still replace, such as Codex's boot composer. */
  readonly lateGateScreen: FrameTest;
};

export type BackstopReleaseTiming = {
  /** When the backstop falls after the first frame; raw caller input re-arms it by as much. */
  readonly backstopMs: number;
  /** When, after the first frame, a late startup gate's screen can take the release. */
  readonly lateGateMs: number;
  /** A timer changed what the current frame can take; an idle CLI does not repaint. */
  readonly onArmed: () => void;
};

export type BackstopRelease = {
  /** The backstop fell with the configured composer still missing. */
  readonly arm: () => void;
  /** Raw caller input: the release waits a full backstop after the caller's last key. */
  readonly callerInput: () => void;
  readonly released: () => boolean;
  /**
   * Whether this settled frame takes held input. The first such frame consumes the release, so
   * only the frame observer that then writes to it may ask; after a hold that followed it, so
   * does the first frame without one, until the CLI confirms it took input.
   */
  readonly tryRelease: (
    facts: ComposerReadyFacts,
    automationInputBlocking: boolean,
    frame: Frame,
  ) => boolean;
  /**
   * A frame after the release: work or the configured composer confirms the CLI took input;
   * before that, a blocking frame is a hold the release outlasts.
   */
  readonly observe: (facts: ComposerReadyFacts, frame: Frame) => void;
  /** After the release and before that confirmation, a refused screen still holds. */
  readonly refusedAfterRelease: (frame: Frame) => boolean;
  /** The cause a status decision the release brings carries in `statusDecisions()`. */
  readonly statusCause: (kind: StatusEvidenceKind) => string | undefined;
  readonly cancel: () => void;
};

export function createBackstopRelease(
  evidence: BackstopReleaseEvidence,
  timing: BackstopReleaseTiming,
): BackstopRelease {
  let backstopFell = false;
  let armed = false;
  let lateGatesPassed = false;
  let released = false;
  let confirmed = false;
  let heldAfterRelease = false;
  let rearm: ReturnType<typeof setTimeout> | undefined;
  let lateGates: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(rearm);
    clearTimeout(lateGates);
  };
  const holds = (facts: ComposerReadyFacts, automationInputBlocking: boolean, frame: Frame) =>
    facts.blocking_prompt_visible ||
    automationInputBlocking ||
    facts.working_visible === true ||
    frame.text.trim() === "" ||
    evidence.refusedStartupScreen(frame.text, frame.cols) ||
    evidence.ownStartupHold(frame.text, frame.cols) ||
    evidence.preInputScreen(frame.text, frame.cols) ||
    (!lateGatesPassed && evidence.lateGateScreen(frame.text, frame.cols));
  return {
    arm: () => {
      backstopFell = true;
      armed = rearm === undefined;
      const wait = timing.lateGateMs - timing.backstopMs;
      if (wait <= 0) lateGatesPassed = true;
      else
        lateGates = setTimeout(() => {
          lateGatesPassed = true;
          timing.onArmed();
        }, wait);
    },
    callerInput: () => {
      if (released) return;
      armed = false;
      clearTimeout(rearm);
      rearm = setTimeout(() => {
        rearm = undefined;
        armed = backstopFell;
        if (armed) timing.onArmed();
      }, timing.backstopMs);
    },
    released: () => released,
    tryRelease: (facts, automationInputBlocking, frame) => {
      if (!armed || (released && !heldAfterRelease)) return false;
      if (holds(facts, automationInputBlocking, frame)) return false;
      released = true;
      heldAfterRelease = false;
      cancel();
      return true;
    },
    observe: (facts, frame) => {
      if (!released || confirmed) return;
      confirmed = facts.working_visible === true || evidence.configured(frame.text, frame.cols);
      heldAfterRelease ||= !confirmed && facts.blocking_prompt_visible;
    },
    refusedAfterRelease: ({ text, cols }) =>
      released && !confirmed && evidence.refusedStartupScreen(text, cols),
    statusCause: (kind) => (released && releaseKinds.has(kind) ? releaseCause : undefined),
    cancel,
  };
}
