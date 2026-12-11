/**
 * The initial-readiness backstop releases held input on an eligible frame after launch handoff.
 * After either that release or input-loop readiness on an unfamiliar composer, each later
 * frame can hold writes again until the CLI shows visible work or its configured composer
 * (PRD §5.3, §5.4, C-API-28, C-API-76).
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
const releaseCause = "the readiness backstop released held input" as const;
type Frame = { readonly text: string; readonly cols?: number | undefined };

/** A screen that can still give way to a late startup gate and its wait after handoff. */
export type LateGate = { readonly screen: FrameTest; readonly delayMs: number };

/** What an adapter knows about the screens the release must not fall on. */
export type BackstopReleaseEvidence = DenylistEvidence & {
  /** A wait of the adapter's own, such as Codex's footer before its requested effort. */
  readonly ownStartupHold?: FrameTest;
  /** Further adapter holds on input-loop readiness, including a requested Codex effort. */
  readonly inputLoopHold?: FrameTest | undefined;
  /** A startup automation menu that holds until it leaves the screen, even after its key. */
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
  /** Input-loop readiness on an unfamiliar composer starts the same per-frame write checks. */
  readonly protectInputLoopWrites: () => void;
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
  /** Whether a settled frame newly releases held input, including clearance of a late hold. */
  readonly judge: (
    facts: ComposerReadyFacts,
    automationInputBlocking: boolean,
    frame: Frame,
  ) => boolean;
  /** From the release until the CLI shows work or its configured composer, the last frame holds. */
  readonly holdsInput: () => boolean;
  /** From the release until the CLI shows work or its configured composer, a listed screen blocks. */
  readonly blocked: () => boolean;
  /** Only a backstop release supplies this status cause. */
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
  let source: "input-loop" | "backstop" | undefined;
  // After the CLI shows work or its configured composer, the release no longer owns the frame.
  let composerOrWorkSeen = false;
  // The composer frame that takes the release once more owes its status decision the cause.
  let causeOwedAtComposer = false;
  const guarding = () => source !== undefined && !composerOrWorkSeen;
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
    protectInputLoopWrites: () => {
      source = "input-loop";
    },
    arm: timers.arm,
    armed: timers.armed,
    callerInput: () => {
      if (source === undefined) timers.callerInput();
    },
    // The release's own readiness keeps the late gate, which its later frames still read.
    readied: () => {
      if (source === "backstop") return;
      timers.end();
      gate.stopPaintTracking();
    },
    released: () => source === "backstop",
    ownsFrame: () => source === "backstop" && !composerOrWorkSeen,
    judge: (facts, automationInputBlocking, frame) => {
      // Before the handoff, the screen is a startup file's, which can read the terminal: no frame
      // takes the release, so none is classified. After a readiness it did not bring, neither.
      if (!gate.paintedAfterHandoff()) return false;
      timers.paintedFrameAfterHandoff();
      if ((source !== "input-loop" && !timers.armed()) || composerOrWorkSeen) return false;
      const { text, cols } = frame;
      const loopHold = source === "input-loop" && evidence.inputLoopHold?.(text, cols) === true;
      if (
        source !== undefined &&
        !loopHold &&
        (facts.working_visible === true || evidence.configured(text, cols))
      ) {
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
      const held = loopHold || listed || holds(facts, automationInputBlocking, frame);
      if (source !== undefined)
        return judgeAfterRelease(after, { held, blocking: facts.blocking_prompt_visible, listed });
      if (!held) source = "backstop";
      return !held;
    },
    holdsInput: () => guarding() && after.lastFrameHeld,
    blocked: () => guarding() && after.listedBlock,
    statusCause: (kind) => {
      if (
        source !== "backstop" ||
        !releaseKinds.has(kind) ||
        (composerOrWorkSeen && !causeOwedAtComposer)
      )
        return undefined;
      causeOwedAtComposer = false;
      return releaseCause;
    },
    cancel: () => {
      composerOrWorkSeen = true;
      timers.end();
      gate.forgetStagedEcho();
    },
  };
}
