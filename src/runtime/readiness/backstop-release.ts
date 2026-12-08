/**
 * From the initial-readiness backstop, held input goes to the first frame with visible text, drawn
 * after the launch shell handed off to the CLI (C-PTY-10), that shows no hold: a recognized
 * dialog or trust prompt, startup automation, visible work, a screen the CLI draws before its
 * input loop is live, a wait of the adapter's own, or a screen on the startup refusal list. A
 * screen a late startup gate can still replace takes it only once the late gate passes, and raw
 * caller input re-arms it (`release-timers.ts`). Until the CLI shows its input target, work or
 * its configured composer, every frame is judged again: one with a hold holds input, a refused
 * screen blocks until a frame without one, and after a blocking frame that frame takes the
 * release again. Implements PRD §5.3 and §5.4 (C-API-76).
 */
import type { StatusEvidenceKind } from "../status-evidence.ts";
import type { ComposerReadyFacts } from "./initial-ready.ts";
import { createReleaseTimers, type ReleaseTiming } from "./release-timers.ts";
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

/** What the readiness gate supplies: the release's timing, and the launch handoff. */
export type BackstopReleaseGate = ReleaseTiming & {
  /** The launch shell handed off to the CLI, which drew after it: no startup file's prompt. */
  readonly handedOff: () => boolean;
};

export type BackstopRelease = {
  /** The backstop judged its frame with the configured composer still missing. */
  readonly arm: () => void;
  /** Raw caller input: the release waits a full backstop after the caller's last key. */
  readonly callerInput: () => void;
  /** Readiness fired. Unless the release brought it, the release can no longer fall. */
  readonly readied: () => void;
  readonly released: () => boolean;
  /**
   * Judge a settled frame, once; it returns whether this frame takes held input. The first frame
   * drawn after the launch handoff without a hold takes it. Until the CLI shows its input target,
   * work or its configured composer, so does the first frame without a hold after a blocking or
   * refused one. Showing the target is no evidence the input was delivered.
   */
  readonly judge: (
    facts: ComposerReadyFacts,
    automationInputBlocking: boolean,
    frame: Frame,
  ) => boolean;
  /** From the release until the CLI shows its input target, the last frame shows a hold. */
  readonly holdsInput: () => boolean;
  /** From the release until the CLI shows its input target, a refused screen blocks. */
  readonly blocked: () => boolean;
  /** The cause a status decision the release brings carries in `statusDecisions()`. */
  readonly statusCause: (kind: StatusEvidenceKind) => typeof releaseCause | undefined;
  readonly cancel: () => void;
};

/** The frames after the release, until the CLI shows its input target. */
type AfterRelease = { heldFrame: boolean; attentionHeld: boolean; refusedBlock: boolean };

/**
 * A frame after the release: any hold holds input, a blocking or refused frame remembers it
 * owes the release again, and a refused one blocks; the next frame without a hold ends the
 * block and, if owed, takes the release again.
 */
function judgeAfterRelease(
  after: AfterRelease,
  held: boolean,
  blocking: boolean,
  refused: boolean,
): boolean {
  after.heldFrame = held;
  if (held) {
    after.attentionHeld ||= blocking;
    after.refusedBlock ||= refused;
    return false;
  }
  after.refusedBlock = false;
  const again = after.attentionHeld;
  after.attentionHeld = false;
  return again;
}

export function createBackstopRelease(
  evidence: BackstopReleaseEvidence,
  gate: BackstopReleaseGate,
): BackstopRelease {
  const timers = createReleaseTimers(gate);
  const after: AfterRelease = { heldFrame: false, attentionHeld: false, refusedBlock: false };
  let released = false;
  // The CLI showed work or its configured composer after the release: no delivery receipt.
  let targetSeen = false;
  const holds = (facts: ComposerReadyFacts, automationInputBlocking: boolean, frame: Frame) => {
    const { text, cols } = frame;
    const answering = facts.blocking_prompt_visible || automationInputBlocking;
    const working = facts.working_visible === true;
    const blank = text.trim() === "";
    const cliStartupHold =
      evidence.ownStartupHold(text, cols) ||
      evidence.preInputScreen(text, cols) ||
      (!timers.lateGatePassed() && evidence.lateGateScreen(text, cols));
    return answering || working || blank || cliStartupHold;
  };
  return {
    arm: timers.arm,
    callerInput: () => {
      if (!released) timers.callerInput();
    },
    // The release's own readiness keeps the late gate, which its later frames still read.
    readied: () => {
      if (!released) timers.end();
    },
    released: () => released,
    judge: (facts, automationInputBlocking, frame) => {
      if (gate.handedOff()) timers.handedOffFrame();
      // After a readiness the release did not bring, no frame takes it.
      if (!timers.armed() || targetSeen) return false;
      const { text, cols } = frame;
      if (released && (facts.working_visible === true || evidence.configured(text, cols))) {
        targetSeen = true;
        return false;
      }
      const refused = evidence.refusedStartupScreen(text, cols);
      const held = refused || holds(facts, automationInputBlocking, frame);
      if (released)
        return judgeAfterRelease(after, held, facts.blocking_prompt_visible || refused, refused);
      // Before the handoff, the screen is a startup file's, which can read the terminal.
      released = !held && gate.handedOff();
      return released;
    },
    holdsInput: () => released && !targetSeen && after.heldFrame,
    blocked: () => released && !targetSeen && after.refusedBlock,
    statusCause: (kind) => (released && releaseKinds.has(kind) ? releaseCause : undefined),
    cancel: timers.end,
  };
}
