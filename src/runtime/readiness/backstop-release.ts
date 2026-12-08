/**
 * From the initial-readiness backstop, held input goes to the first frame with visible text, drawn
 * after the launch shell handed off to the CLI (C-PTY-10), that shows no hold: a recognized
 * dialog or trust prompt, startup automation, visible work, a screen the CLI draws before its
 * input loop is live, a wait of the adapter's own, or a screen on the startup refusal list. A
 * screen a late startup gate can still replace takes it only from the default backstop after the
 * first frame, and raw caller input re-arms it. Until the CLI shows work or its configured
 * composer, every frame is judged again: one with a hold holds input, a refused screen blocks
 * until a frame without one, and after a blocking frame that frame takes the release again.
 * Implements PRD §5.3 and §5.4 (C-API-76).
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
const releaseCause = "the readiness backstop released held input" as const;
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

/** What the readiness gate supplies: the backstop's timing, a frame rejudge, the handoff. */
export type BackstopReleaseGate = {
  /** When the backstop falls after the first frame; raw caller input re-arms it by as much. */
  readonly backstopMs: number;
  /** When, after the first frame, a late startup gate's screen can take the release. */
  readonly lateGateMs: number;
  /** A timer changed what the current frame can take; an idle CLI does not repaint. */
  readonly onRejudge: () => void;
  /** The launch shell handed off to the CLI, which drew after it: no startup file's prompt. */
  readonly handedOff: () => boolean;
};

export type BackstopRelease = {
  /** The first rendered frame, which comes once: `lateGateMs` counts from it. */
  readonly firstFrame: () => void;
  /** The backstop judged its frame with the configured composer still missing. */
  readonly arm: () => void;
  /** Raw caller input: the release waits a full backstop after the caller's last key. */
  readonly callerInput: () => void;
  /** Readiness fired. Unless the release brought it, the release can no longer fall. */
  readonly readied: () => void;
  readonly released: () => boolean;
  /**
   * Judge a settled frame, once; it returns whether this frame takes held input. The first frame
   * without a hold takes it. Until the CLI shows work or its configured composer, so does the
   * first frame without a hold after a blocking or refused one.
   */
  readonly judge: (
    facts: ComposerReadyFacts,
    automationInputBlocking: boolean,
    frame: Frame,
  ) => boolean;
  /** From the release until that confirmation, the last judged frame shows a hold. */
  readonly holdsInput: () => boolean;
  /** From the release until that confirmation, a refused screen blocks until a frame without one. */
  readonly blocked: () => boolean;
  /** The cause a status decision the release brings carries in `statusDecisions()`. */
  readonly statusCause: (kind: StatusEvidenceKind) => typeof releaseCause | undefined;
  readonly cancel: () => void;
};

export function createBackstopRelease(
  evidence: BackstopReleaseEvidence,
  gate: BackstopReleaseGate,
): BackstopRelease {
  let backstopFell = false;
  let armed = false;
  // From the backstop, a late gate at or before it has passed.
  let lateGatesPassed = gate.lateGateMs <= gate.backstopMs;
  let released = false;
  let confirmed = false;
  let heldFrame = false;
  let attentionHeld = false;
  let refusedBlock = false;
  // Readiness fired without the release, which then never falls.
  let ended = false;
  let rearm: ReturnType<typeof setTimeout> | undefined;
  let lateGates: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(rearm);
    clearTimeout(lateGates);
  };
  const holds = (facts: ComposerReadyFacts, automationInputBlocking: boolean, frame: Frame) => {
    const { text, cols } = frame;
    const answering = facts.blocking_prompt_visible || automationInputBlocking;
    const working = facts.working_visible === true;
    const blank = text.trim() === "";
    const cliStartupHold =
      evidence.ownStartupHold(text, cols) ||
      evidence.preInputScreen(text, cols) ||
      (!lateGatesPassed && evidence.lateGateScreen(text, cols));
    return answering || working || blank || cliStartupHold;
  };
  /** A frame after the release, before the CLI confirmed it took input. */
  const judgeAfterRelease = (held: boolean, blocking: boolean, refused: boolean) => {
    heldFrame = held;
    if (held) {
      attentionHeld ||= blocking;
      refusedBlock ||= refused;
      return false;
    }
    refusedBlock = false;
    const again = attentionHeld;
    attentionHeld = false;
    return again;
  };
  return {
    firstFrame: () => {
      if (lateGatesPassed) return;
      lateGates = setTimeout(() => {
        lateGatesPassed = true;
        if (backstopFell) gate.onRejudge();
      }, gate.lateGateMs);
    },
    arm: () => {
      backstopFell = true;
      armed = rearm === undefined;
    },
    callerInput: () => {
      if (released || ended) return;
      armed = false;
      clearTimeout(rearm);
      rearm = setTimeout(() => {
        rearm = undefined;
        armed = backstopFell;
        if (armed) gate.onRejudge();
      }, gate.backstopMs);
    },
    readied: () => {
      if (released) return;
      ended = true;
      cancel();
    },
    released: () => released,
    judge: (facts, automationInputBlocking, frame) => {
      // After a readiness the release did not bring, no frame takes it.
      if (!armed || confirmed || ended) return false;
      const { text, cols } = frame;
      if (released && (facts.working_visible === true || evidence.configured(text, cols))) {
        confirmed = true;
        return false;
      }
      const refused = evidence.refusedStartupScreen(text, cols);
      const held = refused || holds(facts, automationInputBlocking, frame);
      if (released)
        return judgeAfterRelease(held, facts.blocking_prompt_visible || refused, refused);
      // Before the handoff, the screen is a startup file's, which can read the terminal.
      if (held || !gate.handedOff()) return false;
      // The late-gate timer stays: a frame judged after the release can still be that screen.
      released = true;
      return true;
    },
    holdsInput: () => released && !confirmed && heldFrame,
    blocked: () => released && !confirmed && refusedBlock,
    statusCause: (kind) => (released && releaseKinds.has(kind) ? releaseCause : undefined),
    cancel,
  };
}
