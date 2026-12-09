/**
 * The startup denylist's readiness hold (PRD §5.4, C-ATTN-14): a listed screen Elwood does not
 * recognize as a dialog, or answer itself, holds readiness, not writes, until a frame draws the
 * configured composer; a recognized one holds as that dialog or automation does. No listed
 * screen draws a configured composer, so a transcript quoting an entry above one holds nothing.
 * The backstop's release, which never falls on a listed screen, ends the hold too (C-API-76).
 */
import type { ComposerReadyFacts } from "./initial-ready.ts";

export type DenylistHold = {
  /** Judge a frame before readiness; `recognized` is a dialog or automation that owns it. */
  readonly observe: (
    facts: ComposerReadyFacts,
    recognized: boolean,
    frame: string,
    cols?: number,
  ) => void;
  readonly held: () => boolean;
  /** The frame contains a listed phrase; the frame observer asks twice, so it matches once. */
  readonly matches: (frame: string) => boolean;
  /** Readiness fired or the backstop released: nothing holds from then on, and no frame is kept. */
  readonly end: () => void;
};

/** The adapter evidence the denylist reads; the backstop's release reads the same (C-API-76). */
export type DenylistEvidence = {
  /** The frame contains a startup-denylist phrase: a key there picks an option outside it. */
  readonly matchesStartupDenylist: (frame: string) => boolean;
  readonly configured: (frame: string, cols?: number) => boolean;
};

export function createDenylistHold(evidence: DenylistEvidence): DenylistHold {
  let held = false;
  let ended = false;
  // This session's own last match, so another session's frame is never kept here.
  let matched: { readonly frame: string; readonly listed: boolean } | undefined;
  const matches = (frame: string) => {
    if (matched?.frame !== frame) {
      matched = { frame, listed: evidence.matchesStartupDenylist(frame) };
    }
    return matched.listed;
  };
  return {
    observe: (facts, recognized, frame, cols) => {
      if (ended) return;
      const listed = !(held || recognized) && matches(frame);
      held = (held || listed) && !(facts.composer_visible && evidence.configured(frame, cols));
    },
    held: () => held,
    matches,
    end: () => {
      ended = true;
      held = false;
      matched = undefined;
    },
  };
}
