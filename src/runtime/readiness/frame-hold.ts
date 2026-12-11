/**
 * A session's per-frame startup holds before its first readiness (PRD §5.3, C-API-28): a
 * recognized dialog, startup automation or an unrecognized startup screen's block, which hold
 * physical writes too, and a startup-denylist screen's readiness hold (§5.4, C-ATTN-14). It
 * keeps the latest frame, which the gate's later judgments read.
 */
import { createDenylistHold, type DenylistEvidence, type DenylistHold } from "./denylist-hold.ts";
import type { ComposerReadyFacts } from "./initial-ready.ts";

export type LatestFrame = {
  readonly facts: ComposerReadyFacts;
  readonly frame: string;
  readonly cols: number | undefined;
};

export type FrameHold = {
  /**
   * Read one frame. `ownBlock` is Elwood's block on an unrecognized startup screen: from the
   * deadline it reaches the frame as a blocking prompt, but it is no recognized dialog, which
   * would already have ended it (C-ATTN-11).
   */
  readonly observe: (
    facts: ComposerReadyFacts,
    automationInputBlocking: boolean,
    frame: string,
    cols: number | undefined,
    ownBlock: boolean,
  ) => void;
  /** A recognized dialog, startup automation or the unrecognized startup block. */
  readonly blocking: () => boolean;
  /** A real refusal still needs clearance, independently of an unknown-screen block. */
  readonly heldByRefusal: () => boolean;
  /**
   * Per frame, when its automation hold is an answered trust prompt that has left the screen:
   * whether no recognized dialog is in its place, so the backstop's view drops it (C-API-76).
   */
  readonly observeAnsweredTrustHoldGone: (gone: (() => boolean) | undefined) => void;
  /**
   * Blocking as the fallen backstop sees it: with the release armed, an answered trust hold that
   * has gone holds nothing; while a raw-input or `answerDialog` re-arm is pending, it still holds.
   */
  readonly blockingFromBackstop: (releaseArmed: boolean) => boolean;
  /** Blocking, or a listed screen's hold. */
  readonly held: () => boolean;
  readonly latest: () => LatestFrame | undefined;
  readonly denylist: DenylistHold;
};

const never = () => false;
/** Without an adapter's evidence, no screen holds as a listed one. */
export const noStartupDenylist: DenylistEvidence = {
  matchesStartupDenylist: never,
  configured: never,
};

export function createFrameHold(evidence: DenylistEvidence): FrameHold {
  let blocking: "native" | "unrecognized" | undefined;
  let answeredTrustHoldGone: (() => boolean) | undefined;
  let latest: LatestFrame | undefined;
  const denylist = createDenylistHold(evidence);
  return {
    observe: (facts, automationInputBlocking, frame, cols, ownBlock) => {
      const recognized = automationInputBlocking || (facts.blocking_prompt_visible && !ownBlock);
      denylist.observe(facts, recognized, frame, cols);
      // A dialog's deferred mark waits for idle; ordinary cold-start work still
      // retains the existing hook/deadline path instead of waiting on itself.
      if (recognized) blocking = "native";
      else if (facts.blocking_prompt_visible) blocking ??= "unrecognized";
      else if (facts.composer_visible && !facts.working_visible) blocking = undefined;
      latest = { facts, frame, cols };
    },
    blocking: () => blocking !== undefined,
    heldByRefusal: () => blocking === "native" || denylist.held(),
    observeAnsweredTrustHoldGone: (gone) => {
      answeredTrustHoldGone = gone;
    },
    blockingFromBackstop: (releaseArmed) =>
      blocking !== undefined && !(releaseArmed && answeredTrustHoldGone?.() === true),
    held: () => blocking !== undefined || denylist.held(),
    latest: () => latest,
    denylist,
  };
}
