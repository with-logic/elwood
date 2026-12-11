/**
 * Wires the Claude transcript watcher into the session's activity stream.
 * Implements PRD §5.4 (C-CLAUDE-15): committed assistant text and tool activity
 * come from the transcript(s), so an un-sent ghost-text suggestion never posts.
 */

import * as activity from "../../core/activity/index.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import { createTranscriptObservation } from "../../core/transcript/observation.ts";
import {
  createTranscriptWarningRouter,
  type TranscriptWarningSink,
} from "../../core/transcript/warning-router.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import { ClaudeTranscriptWatcher } from "../transcript/index.ts";
import {
  dropWarning,
  promptListenerWarning,
  readErrorWarning,
  transcriptFailureWarning,
  transcriptTurnObserverWarning,
} from "../transcript/warnings.ts";

/** The session surface the watcher emits warnings through (live-only). */
export type WarningSink = TranscriptWarningSink;

/** The narrow emitter surface the transcript wiring needs (activity only). */
export type TranscriptActivityEmitter = Pick<
  TypedEmitter<{ activity: activity.ElwoodActivityEvent }>,
  "emit" | "observeRejections"
>;

/** A watcher plus a hook to flush any early-buffered warnings once the sink exists. */
export type WiredTranscriptWatcher = {
  readonly watcher: ClaudeTranscriptWatcher;
  /** Include deferred startup diagnostics in the exit-order barrier. */
  readonly duringDelivery: (work: () => void) => void;
  /** Flush warnings buffered before the session sink existed; call once it does. */
  readonly flushPendingWarnings: () => void;
  /**
   * Drain within the watcher-wide chunk and wall-clock budgets (§9.2). A failed
   * drain emits a content-free `transcript_poll_stopped` diagnostic for
   * `phase: "final_flush"`. Listener faults are contained so `afterFlush` can
   * emit `terminal:exit` and reap the PTY (C-LIFE-10).
   */
  readonly finishSafely: (afterFlush?: () => void) => void;
};

/** Deliver committed transcript activity and bounded diagnostics. The warning sink is
 * wired after startup, so earlier warnings are buffered until it is available (PRD §5.7). */
export function createTranscriptWatcher(
  elwoodSessionId: string,
  emitter: TranscriptActivityEmitter,
  sink?: () => WarningSink | undefined,
  // Poll-cadence override forwarded to the watcher's existing test seam; production
  // omits it and the watcher uses its default cadence. Internal only (not a PRD flag).
  pollIntervalMs?: number,
  onLiveRecord?: (
    item: unknown,
    turnId: string | undefined,
    deliver: (work: () => unknown) => void,
  ) => unknown,
): WiredTranscriptWatcher {
  // The shared router buffers diagnostics observed BEFORE the sink exists (the watcher
  // is built first) and delivers each exactly once with clear-before-delivery + throw
  // containment (see core/transcript/warning-router). `sink` is optional here; when
  // omitted the router simply buffers with no sink to flush to.
  const warnings = createTranscriptWarningRouter(() => sink?.());
  let deliveryDepth = 0;
  function duringDelivery<T>(work: () => T): T {
    deliveryDepth += 1;
    try {
      return work();
    } finally {
      deliveryDepth -= 1;
    }
  }
  const route = (warning: Parameters<typeof warnings.route>[0]) =>
    duringDelivery(() => warnings.route(warning));
  const flushPendingWarnings = () => duringDelivery(warnings.flushPendingWarnings);
  let deliveryFinished = false;
  const isFinished = () => deliveryFinished;
  const promptActivity = createTranscriptObservation(emitter, duringDelivery, isFinished, () =>
    route(promptListenerWarning(elwoodSessionId)),
  );
  const turnObservation = createTranscriptObservation(emitter, duringDelivery, isFinished, () =>
    route(transcriptTurnObserverWarning(elwoodSessionId)),
  );
  const watcher = new ClaudeTranscriptWatcher(
    elwoodSessionId,
    (event) => {
      const projected = activity.activityFromClaudeTranscript(event);
      const deliver = () => emitter.emit("activity", projected);
      if (event.summary.kind === "user_message") promptActivity.deliver(deliver);
      else duringDelivery(deliver);
    },
    {
      ...(onLiveRecord && {
        onLiveRecord: (item, turnId) =>
          turnObservation.deliver(() => onLiveRecord(item, turnId, turnObservation.deliver)),
      }),
      taskPromptDelivery: (deliver) => outsideStopInput(() => promptActivity.deliver(deliver)),
      onUsageLimit: route,
      onDrop: (notice) => route(dropWarning(notice)),
      onReadError: (notice) => route(readErrorWarning(notice)),
      onFailure: (error, phase) => route(transcriptFailureWarning(elwoodSessionId, error, phase)),
      ...(pollIntervalMs === undefined ? {} : { pollIntervalMs }),
    },
  );
  // C-LIFE-10: flush trailing committed items behind an error boundary, then run
  // `afterFlush` (terminal:exit emission, status, reap) in a `finally` so a throwing
  // flush listener can never abort lifecycle completion. A flush failure is contained
  // and surfaced as a bounded diagnostic; a throwing diagnostic route is swallowed.
  const noop = () => undefined;
  const finishSafely = (afterFlush: () => void = noop) => {
    if (deliveryDepth > 0) {
      // A listener can synchronously stop the PTY; finish transcript and diagnostic
      // fan-out before terminal finalization closes the consumer's activity stream.
      queueMicrotask(() => finishSafely(afterFlush));
      return;
    }
    try {
      watcher.finish();
    } catch (error) {
      try {
        // A failed FINAL flush (runtime cleanup or exit) is phase-labelled so an
        // operator can tell lost trailing shutdown activity from a live poll failure.
        route(transcriptFailureWarning(elwoodSessionId, error, "final_flush"));
      } catch {} // a diagnostic-listener bug must not block lifecycle completion
    } finally {
      try {
        // Report failures queued during the drain before the final lifecycle callback.
        turnObservation.flushPendingWarning();
        promptActivity.flushPendingWarning();
      } finally {
        deliveryFinished = true;
        afterFlush();
      }
    }
  };
  return { watcher, duringDelivery, flushPendingWarnings, finishSafely };
}

/** Turn-boundary hooks: a first observe here recovers the already-committed tail. */
const turnBoundaryHooks = new Set(["Stop", "SubagentStop"]);

/** The narrow watcher surface observeTranscript drives (observe + retire only). */
export type ObservableTranscript = Pick<ClaudeTranscriptWatcher, "observe" | "retire">;

/**
 * Points the watcher at every transcript path the hook payload carries. A
 * `SubagentStop` event has both a main `transcript_path` and a required
 * `agent_transcript_path`; both must be observed (PRD §5.4). The watcher keeps
 * one cursor per path. A pending textless submit can use the initial prompt
 * evidence even on an already-observed path.
 *
 * Assistant and tool tail replay runs only when the first observe lands on a
 * turn-boundary hook (`Stop`/`SubagentStop`) — the case where a just-committed
 * turn would otherwise be missed. On `SessionStart`/resume the first observe
 * baselines at EOF with no recovery, so a resumed session never republishes the
 * prior conversation's final assistant/tool turn (PRD §5.4, C-CLAUDE-15).
 */
export function observeTranscript(
  watcher: ObservableTranscript,
  event: { readonly [key: string]: unknown },
): void {
  const hook = event["hook_event_name"] as string;
  const recoverTail = turnBoundaryHooks.has(hook);
  for (const key of ["transcript_path", "agent_transcript_path"]) {
    const path = event[key];
    if (typeof path !== "string" || path.length === 0) continue;
    watcher.observe(
      path,
      recoverTail,
      claudePromptId(event["prompt_id"]),
      key === "agent_transcript_path",
    );
    // A SubagentStop's agent transcript is a one-shot input: flush it now and
    // retire it from active polling so a long session with many subagents does
    // not accumulate cursors statted twice a second forever (PRD §5.4). The flush
    // shares the watcher-wide terminal budget and a wall-clock slice, so it cannot
    // stall the hook-dispatch path with a hundreds-of-MiB synchronous loop (§9.2).
    if (hook === "SubagentStop" && key === "agent_transcript_path") watcher.retire(path);
  }
}

/** Connect committed roots before publishing their activity to the host. */
export function watchClaudeTurnTranscript(
  id: string,
  emitter: TranscriptActivityEmitter,
  sink: () => WarningSink | undefined,
  session: () =>
    | Pick<import("./instance.ts").ClaudeSessionImpl, "observeClaudeTurnRecord">
    | undefined,
): WiredTranscriptWatcher {
  return createTranscriptWatcher(id, emitter, sink, undefined, (item, turnId) =>
    session()?.observeClaudeTurnRecord(item, turnId),
  );
}
