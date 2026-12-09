/**
 * When the readiness backstop's release may fall (PRD §5.3, C-API-76): once the backstop's
 * judgment arms it, a full backstop after raw caller input's last key, and never after a
 * readiness the release did not bring. An adapter's late gate passes its own fixed time after
 * the CLI's first frame after the launch handoff (C-PTY-10), such as 60 seconds for Codex's boot
 * composer, so a slow login profile does not use up the time a late trust prompt can take to
 * follow it. An adapter without a late gate starts no timer for one.
 */

/** The release's timing, and the gate's re-read of its current frame. */
export type ReleaseTiming = {
  /** When the backstop falls after the first frame; raw caller input re-arms it by as much. */
  readonly backstopMs: number;
  /** A timer changed what the current frame can take; an idle CLI does not repaint. */
  readonly onRejudge: () => void;
};

export type ReleaseTimers = {
  /** A settled frame drawn after the launch handoff; the late gate counts from the first. */
  readonly paintedFrameAfterHandoff: () => void;
  readonly lateGatePassed: () => boolean;
  /** The backstop judged its frame with the configured composer still missing. */
  readonly arm: () => void;
  /** Armed, with no caller key's re-arm pending, and not ended. */
  readonly armed: () => boolean;
  /**
   * Raw caller input or a host's `answerDialog` call before the release: it waits a full
   * backstop after the last of them.
   */
  readonly callerInput: () => void;
  /** No release can fall any more: its timers stop. */
  readonly end: () => void;
};

/** `lateGateMs`: the adapter's late gate, after the CLI's first frame after the handoff. */
export function createReleaseTimers(
  timing: ReleaseTiming,
  lateGateMs: number | undefined,
): ReleaseTimers {
  let backstopFell = false;
  let armed = false;
  let ended = false;
  let lateGatePassed = false;
  let lateGate: ReturnType<typeof setTimeout> | undefined;
  let rearm: ReturnType<typeof setTimeout> | undefined;
  return {
    paintedFrameAfterHandoff: () => {
      if (lateGateMs === undefined || lateGate !== undefined || ended) return;
      lateGate = setTimeout(() => {
        lateGatePassed = true;
        if (backstopFell) timing.onRejudge();
      }, lateGateMs);
    },
    lateGatePassed: () => lateGatePassed,
    arm: () => {
      backstopFell = true;
      armed = rearm === undefined;
    },
    armed: () => armed && !ended,
    callerInput: () => {
      if (ended) return;
      armed = false;
      clearTimeout(rearm);
      rearm = setTimeout(() => {
        rearm = undefined;
        armed = backstopFell;
        if (armed) timing.onRejudge();
      }, timing.backstopMs);
    },
    end: () => {
      ended = true;
      clearTimeout(rearm);
      clearTimeout(lateGate);
    },
  };
}
