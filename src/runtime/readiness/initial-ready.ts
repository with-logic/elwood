/**
 * One-shot initial readiness, deferred marks and the readiness backstop.
 * Implements PRD §5.3/§9.4, C-API-19, C-API-28, C-API-76, and the deadline of C-ATTN-11.
 *
 * A pre-input hook or a quiet input-loop signal marks either launch through this gate.
 * Without either, a cold start waits for the configured-composer deadline. On resume
 * the first configured composer can mark readiness too. The gate defers marks while
 * a dialog, automation, or unrendered output holds input. At the backstop it reports
 * missing evidence and judges later frames for release under C-API-76.
 */

import { runContained } from "../../core/contained.ts";

export type InitialReady = {
  /** Permanently cancel readiness, including frames drained after process exit. */
  readonly cancel: () => void;
  readonly replay: () => void;
  readonly armDeadline: () => void;
  /** Request initial readiness once the active holds clear. */
  readonly mark: () => void;
  /**
   * Retry a deferred readiness mark once holds clear and the received PTY output settles.
   * A deadline mark still waits for the configured composer (C-API-28, C-API-76).
   */
  readonly retryWhenReleased: (readinessHeld: boolean) => void;
};

/** The rendered-frame facts the resume-composer readiness path inspects. */
export type ComposerReadyFacts = {
  readonly composer_visible: boolean;
  /** Present on rendered readings; work must not release deferred initial readiness. */
  readonly working_visible?: boolean;
  readonly blocking_prompt_visible: boolean;
};

/** A resumed session can mark readiness on its first verified configured composer (C-API-76). */
export function markReadyOnResumeInputTarget(
  ready: Pick<InitialReady, "mark">,
  resumed: boolean,
  facts: ComposerReadyFacts,
  inputTargetShown: () => boolean,
  readinessHeld = false,
): void {
  if (
    resumed &&
    facts.composer_visible &&
    !facts.blocking_prompt_visible &&
    !readinessHeld &&
    inputTargetShown()
  )
    ready.mark();
}

/** How long after the first rendered frame the deadline falls. */
export const initialDeadlineMs = 10_000;
/** `readinessBackstopMs` when a start or resume omits it (C-API-75). */
export const defaultReadinessBackstopMs = 60_000;

/** The configured composer evidence and its startup timers (C-API-76). */
export type InputTargetEvidence = {
  /** The latest frame is an input target outside any blocking dialog. */
  readonly shown: () => boolean;
  readonly onBackstop: () => void;
  /** The deadline passed without readiness (C-ATTN-11). */
  readonly onDeadline?: () => void;
  readonly backstopMs?: number;
};

/**
 * Deadline marks require configured-composer evidence when supplied. The backstop warns
 * once about its absence (C-API-76).
 */
export function initialReady(
  callback: () => void,
  deadlineMs = initialDeadlineMs,
  isReadinessHeld: () => boolean = () => false,
  target?: InputTargetEvidence,
): InitialReady {
  const isInputTargetShown = () => target === undefined || target.shown();
  let ready = false;
  let cancelled = false;
  let deferredByHold = false;
  let awaitingTarget = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let backstop: ReturnType<typeof setTimeout> | undefined;
  /**
   * Timer marks are contained. A mark whose callback throws leaves `ready` false; a later
   * readiness hook, or for the deadline the backstop, retries it.
   */
  const markFromTimer = () => {
    try {
      awaitingTarget = !isInputTargetShown();
      if (!awaitingTarget) mark();
    } catch {
      // Retried by a later readiness hook or timer, as above.
    }
  };
  const mark = () => {
    if (ready || cancelled) return;
    // createReadinessGate owns the composite hold: human/automation gates, their
    // working or partial clearance frames, including startup, and unrendered PTY
    // output. Remember the request and re-fire it from retryWhenReleased once that hold
    // releases — never latch here, so readiness is neither drained into the dialog nor
    // starved by it.
    if (isReadinessHeld()) {
      deferredByHold = true;
      return;
    }
    deferredByHold = false;
    // Latch AFTER the callback returns, so if it throws (a throwing status/activity
    // listener) readiness is NOT consumed and a later hook/deadline/frame retries —
    // a failed transition must never permanently starve the queue (C-API-28).
    callback();
    ready = true;
    clearTimeout(deadline);
    clearTimeout(backstop);
  };
  return {
    cancel: () => {
      cancelled = true;
      clearTimeout(deadline);
      clearTimeout(backstop);
    },
    mark,
    retryWhenReleased: (readinessHeld) => {
      if (ready || readinessHeld) return;
      // A hold-deferred mark retries when the hold releases. A deadline waiting on
      // input-target evidence retries when the adapter shows a target.
      if (deferredByHold || (awaitingTarget && isInputTargetShown())) mark();
    },
    replay: () => void (!cancelled && ready && callback()),
    // Timer readiness still requires the adapter's input evidence; the backstop reports
    // missing evidence and arms the gate's release, which judges frames itself. Observer
    // throws stay contained so later hooks or frames can retry.
    armDeadline: () => {
      if (cancelled || ready) return;
      deadline ??= setTimeout(() => {
        markFromTimer();
        // Observer failure must not stop the timer path, as below.
        if (!ready) runContained(() => target?.onDeadline?.());
      }, deadlineMs);
      backstop ??= setTimeout(() => {
        markFromTimer();
        try {
          if (!ready && target && !target.shown()) target.onBackstop();
        } catch {
          // A throwing evidence check arms no release; a throwing report still arms it.
        }
      }, target?.backstopMs ?? defaultReadinessBackstopMs);
    },
  };
}
