/**
 * From the initial-readiness backstop, held input goes to the first frame with visible text, drawn
 * after the launch shell handed off to the CLI (C-PTY-10), that shows no hold: a recognized
 * dialog or trust prompt, startup automation, visible work, a screen the CLI draws before its
 * input loop is live, a wait of the adapter's own, or a screen on the startup denylist. A
 * screen a late startup gate can still replace takes it only once the late gate passes, and raw
 * caller input re-arms it (`release-timers.ts`). Until the CLI shows work or its configured
 * composer, every frame is judged again: one with a hold holds input, a listed screen blocks
 * until a frame without one, and the first frame without a hold after a blocking or listed
 * frame takes the release again. Implements PRD §5.3 and §5.4 (C-API-76).
 */
import type { StatusEvidenceKind } from "../status-evidence.ts";
import type { DenylistEvidence } from "./denylist-hold.ts";
import type { ComposerReadyFacts } from "./initial-ready.ts";
import { createReleaseTimers, type ReleaseTiming } from "./release-timers.ts";

type FrameTest = (frame: string, cols?: number) => boolean;
/** The status decisions the release brings, named with a content-free cause. */
const releaseKinds: ReadonlySet<StatusEvidenceKind> = new Set([
  "initial_ready",
  "blocking_prompt_cleared",
]);
const releaseCause = "a verified composer appeared after the readiness backstop" as const;
type Frame = { readonly text: string; readonly cols?: number | undefined };

/**
 * A screen a late startup gate can still replace, such as Codex's boot composer, and how long
 * after the CLI's first frame after the launch handoff it waits before it can take the release.
 * That time is fixed: a shorter host backstop does not shorten it.
 */
export type LateGate = { readonly screen: FrameTest; readonly delayMs: number };

/** What an adapter knows about the screens the release must not fall on. */
export type BackstopReleaseEvidence = DenylistEvidence & {
  /** A wait of the adapter's own, such as Codex's footer before its requested effort. */
  readonly ownStartupHold?: FrameTest;
  /**
   * A menu the adapter's startup automation declines itself, such as Claude's browser-tools
   * prompt: Enter there picks an option, so it holds while it is on screen, even after its key.
   */
  readonly automatedPrompt?: FrameTest;
  /** A screen the CLI draws before its input loop is live: a boot frame or resume placeholder. */
  readonly preInputScreen: FrameTest;
  /** Without one, no screen waits for a late gate. */
  readonly lateGate?: LateGate;
};

/** What the readiness gate supplies: the release's timing, the launch handoff, staged echo. */
export type BackstopReleaseGate = ReleaseTiming & {
  /** The launch shell handed off to the CLI, which drew after it: no startup file's prompt. */
  readonly paintedAfterHandoff: () => boolean;
  /** `text` without Elwood's staged input the CLI echoes at its input cursor, if it does. */
  readonly withoutStagedEcho: (text: string) => string;
  /** No frame is judged for that echo any more: drop what it kept of the staged input. */
  readonly forgetStagedEcho: () => void;
  /** Readiness came without the release, which reads the handoff's paint no more. */
  readonly stopPaintTracking: () => void;
};

export type BackstopRelease = {
  /** The backstop judged its frame with the configured composer still missing. */
  readonly arm: () => void;
  /** The backstop fell, no raw input or `answerDialog` re-arm is pending, and it has not ended. */
  readonly armed: () => boolean;
  /** Raw caller input or a host's `answerDialog` call: the release waits a full backstop after. */
  readonly callerInput: () => void;
  /** Readiness fired. Unless the release brought it, the release can no longer fall. */
  readonly readied: () => void;
  readonly released: () => boolean;
  /** From the release until the CLI shows work or its configured composer (C-API-77). */
  readonly ownsFrame: () => boolean;
  /**
   * Judge a settled frame, once; it returns whether this frame takes held input. The first frame
   * drawn after the launch handoff without a hold takes it. Until the CLI shows work or its
   * configured composer, so does the first frame without a hold after a blocking or listed one.
   * Neither is evidence the input was delivered.
   */
  readonly judge: (
    facts: ComposerReadyFacts,
    automationInputBlocking: boolean,
    frame: Frame,
  ) => boolean;
  /** From the release until the CLI shows work or its configured composer, the last frame holds. */
  readonly holdsInput: () => boolean;
  /** From the release until the CLI shows work or its configured composer, a listed screen blocks. */
  readonly blocked: () => boolean;
  /**
   * The cause a status decision carries in `statusDecisions()` while the release owns the
   * frame: from the release until the CLI shows work or its configured composer.
   */
  readonly statusCause: (kind: StatusEvidenceKind) => typeof releaseCause | undefined;
  readonly cancel: () => void;
};

/** The frames after the release, until the CLI shows work or its configured composer. */
type AfterRelease = { lastFrameHeld: boolean; releaseOwed: boolean; listedBlock: boolean };
/** One frame after the release: whether it holds, shows a recognized dialog, or is listed. */
type FrameAfterRelease = {
  readonly held: boolean;
  readonly blocking: boolean;
  readonly listed: boolean;
};

/**
 * After the release, a held frame holds input; a blocking or listed one owes the release again,
 * and a listed one blocks. The next frame without a hold ends the block and takes an owed release.
 */
function judgeAfterRelease(after: AfterRelease, frame: FrameAfterRelease): boolean {
  after.lastFrameHeld = frame.held;
  if (frame.held) {
    after.releaseOwed ||= frame.blocking || frame.listed;
    after.listedBlock ||= frame.listed;
    return false;
  }
  after.listedBlock = false;
  const again = after.releaseOwed;
  after.releaseOwed = false;
  return again;
}

export function createBackstopRelease(
  evidence: BackstopReleaseEvidence,
  gate: BackstopReleaseGate,
): BackstopRelease {
  const { lateGate } = evidence;
  const timers = createReleaseTimers(gate, lateGate?.delayMs);
  const after: AfterRelease = { lastFrameHeld: false, releaseOwed: false, listedBlock: false };
  let released = false;
  // After the CLI shows work or its configured composer, the release no longer owns the frame.
  let composerOrWorkSeen = false;
  // The composer frame that takes the release once more owes its status decision the cause.
  let causeOwedAtComposer = false;
  const owns = () => released && !composerOrWorkSeen;
  const holds = (facts: ComposerReadyFacts, automationInputBlocking: boolean, frame: Frame) => {
    const { text, cols } = frame;
    const answering =
      facts.blocking_prompt_visible ||
      automationInputBlocking ||
      evidence.automatedPrompt?.(text, cols) === true;
    const working = facts.working_visible === true;
    const blank = text.trim() === "";
    const cliStartupHold =
      evidence.ownStartupHold?.(text, cols) === true ||
      evidence.preInputScreen(text, cols) ||
      (lateGate !== undefined && !timers.lateGatePassed() && lateGate.screen(text, cols));
    return answering || working || blank || cliStartupHold;
  };
  return {
    arm: timers.arm,
    armed: timers.armed,
    callerInput: () => {
      if (!released) timers.callerInput();
    },
    // The release's own readiness keeps the late gate, which its later frames still read.
    readied: () => {
      if (released) return;
      timers.end();
      gate.stopPaintTracking();
    },
    released: () => released,
    ownsFrame: owns,
    judge: (facts, automationInputBlocking, frame) => {
      // Before the handoff, the screen is a startup file's, which can read the terminal: no frame
      // takes the release, so none is classified. After a readiness it did not bring, neither.
      if (!gate.paintedAfterHandoff()) return false;
      timers.paintedFrameAfterHandoff();
      if (!timers.armed() || composerOrWorkSeen) return false;
      const { text, cols } = frame;
      if (released && (facts.working_visible === true || evidence.configured(text, cols))) {
        composerOrWorkSeen = true;
        gate.forgetStagedEcho();
        // A configured composer holding the draft ends a block the release raised, which the
        // CLI's composer facts read only on an empty composer, so it takes the release once more.
        causeOwedAtComposer = facts.working_visible !== true && after.releaseOwed;
        return causeOwedAtComposer;
      }
      // A frame with no listed phrase is no listed screen, whatever Elwood staged, so only a
      // frame with one pays for leaving out the echo of a draft that can be megabytes.
      const listed =
        evidence.matchesStartupDenylist(text) &&
        evidence.matchesStartupDenylist(gate.withoutStagedEcho(text));
      const held = listed || holds(facts, automationInputBlocking, frame);
      if (released)
        return judgeAfterRelease(after, { held, blocking: facts.blocking_prompt_visible, listed });
      released = !held && evidence.configured(text, cols);
      return released;
    },
    holdsInput: () => owns() && after.lastFrameHeld,
    blocked: () => owns() && after.listedBlock,
    statusCause: (kind) => {
      if (!(releaseKinds.has(kind) && (owns() || causeOwedAtComposer))) return undefined;
      causeOwedAtComposer = false;
      return releaseCause;
    },
    cancel: () => {
      timers.end();
      gate.forgetStagedEcho();
    },
  };
}
