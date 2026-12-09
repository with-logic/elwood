/**
 * Shared hook-backed readiness evidence checks and the initial-readiness backstop.
 * Implements PRD §5.3/§9.4, C-API-19, C-API-28, C-API-76, and the deadline of C-ATTN-11.
 *
 * On a COLD start both adapters gate the first queued message on a pre-input
 * readiness hook — Claude's `InstructionsLoaded`, Codex's `SessionStart` — the CLI's
 * authoritative "initialized and accepting input" signal, fired via `mark`. The
 * rendered composer is NOT a readiness signal on cold start: it paints as a boot
 * placeholder before input is accepted, so releasing the first queued message on it
 * would swallow the message. On RESUME the conversation already exists, so
 * `markReadyOnResumeInputTarget` releases readiness on the first input target, a
 * CONFIGURED composer or the backstop release's frame, instead of the deadline, subject to `createReadinessGate`'s composite hold:
 * human/automation gates, their working or partial clearance frames, and PTY output
 * that has not rendered yet. A composer
 * marker alone is not that evidence: a resumed CLI paints a loading placeholder with
 * the marker, and a startup dialog can select a row with it (Codex 0.171.0's update
 * offer draws `› 1. Update now`). The hooks differ on resume:
 * Codex does NOT re-fire `SessionStart` (so the composer is the fast signal), while
 * Claude's `InstructionsLoaded` DOES re-fire — so a resumed Claude is a hook/composer
 * race, whichever arrives first (readiness is idempotent). A deadline provides
 * fallback readiness, subject to configured-composer evidence when supplied. Its
 * backstop reports missing evidence; from then on the session's gate releases held input on
 * the first frame without a hold, never a startup-denylist screen (C-API-76).
 */

import { runContained } from "../../core/contained.ts";

export type InitialReady = {
  /** Permanently cancel readiness, including frames drained after process exit. */
  readonly cancel: () => void;
  readonly replay: () => void;
  readonly armDeadline: () => void;
  /** Fire readiness now (one-shot) — the pre-input readiness hook path. */
  readonly mark: () => void;
  /**
   * Per rendered frame: re-attempt a hook/deadline mark the composite readiness hold
   * deferred, once it releases (a dialog must clear, before the backstop's release to a
   * nonblocking idle composer and from it to a frame without a hold, and received PTY output
   * must render), or a deadline mark still waiting for its input target:
   * before the backstop's release the configured composer, and from it a frame without a
   * hold, which no configured composer need confirm (C-API-28, C-API-76).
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

/**
 * On RESUME, mark readiness on the first input-target frame: a composer is
 * visible, no blocking dialog is on screen, AND the frame is an input target
 * (`inputTargetShown`): before the backstop's release, a composer the adapter verified as a
 * configured session's (the deadline's evidence); from the release, also a frame the release
 * fell on, which no configured composer need confirm (C-API-76). Ordinary Codex `›` and
 * Claude `❯` composers share their dialog's option caret; Codex `ultra` uses the
 * distinct `»`. A dialog frame must NOT latch readiness, or a queued message's Enter
 * could approve it; readiness waits for the composite hold owned by
 * `createReadinessGate` to release on verified idle. An unrecognized screen is no
 * dialog to the fact table, so before the release only the configured composer keeps input
 * off it, and a caller without that evidence passes a predicate that never confirms.
 * Cold start (`resumed: false`) never fires here, so the
 * composer stays an unsafe signal there (C-API-28).
 */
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

/**
 * Where held input can go. Before the backstop's release that is only the configured composer;
 * the release adds its frames without a hold, so `shown` is no proof of a configured composer.
 */
export type InputTargetEvidence = {
  /** The latest frame is an input target outside any blocking dialog. */
  readonly shown: () => boolean;
  readonly onBackstop: () => void;
  /** The deadline passed without readiness (C-ATTN-11). */
  readonly onDeadline?: () => void;
  readonly backstopMs?: number;
};

/**
 * Deadline marks require input-target evidence when supplied. The backstop warns once if it is
 * missing; `target.shown` then also accepts the frames the gate's backstop release falls on
 * (C-API-76). Elapsed time alone never writes into a dialog.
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
