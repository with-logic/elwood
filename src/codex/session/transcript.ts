/**
 * Wires the bounded Codex transcript watcher to the session's warning sink.
 * The watcher is constructed BEFORE the session object, so a drop/read-error
 * notice observed early is BUFFERED and flushed through `emitWarnings` (which
 * emits it as a live `warning` + `activity`) once the sink exists — never dropped.
 * The caller MUST invoke `flushPendingWarnings` right after building the session so
 * a single early notice with no follow-up is not stranded. Warnings are live-only
 * (never persisted, counted, or replayed). Mirrors Claude's wiring. PRD §5.4/§5.7.
 */

import * as activity from "../../core/activity/index.ts";
import * as observation from "../../core/activity/session-observation.ts";
import {
  createTranscriptWarningRouter,
  type TranscriptWarningSink,
} from "../../core/transcript/warning-router.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { loadCodexRolloutPath } from "../../state/codex-rollout.ts";
import type { SessionRuntime } from "../../state/runtime-paths.ts";
import { CodexClipboardCopies } from "../images/clipboard-copies.ts";
import {
  CodexTranscriptWatcher,
  codexDropWarning,
  codexPollStoppedWarning,
  codexReadErrorWarning,
} from "../transcript/index.ts";
import { codexTurnFailureActivity, confirmCodexRejection } from "../transcript/rejection.ts";
import { seedCodexResumeCursor } from "../transcript/resume-cursor.ts";
import { CodexUsageLimitObserver, codexUsageLimitWarning } from "../transcript/usage-limit.ts";
import type { CodexTurnCommit } from "./turn-commit.ts";
import type { CodexEventMap } from "./types.ts";
import {
  codexResumeModelReadFailedWarning,
  codexRolloutLocatorUnavailableWarning,
  imageCopyRemovalFailedWarning,
} from "./warnings.ts";

/** A watcher plus the hook to flush any diagnostics buffered before the sink existed. */
type WiredCodexTranscriptWatcher = {
  readonly watcher: CodexTranscriptWatcher;
  readonly seedResume: (
    runtime: Pick<SessionRuntime, "sessionDir" | "stateOwnership">,
    nativeSessionId: string | undefined,
    includeModel: boolean,
  ) => string | undefined;
  /** Include deferred startup-warning fan-out in the exit-order barrier. */
  readonly duringDelivery: (work: () => void) => void;
  readonly flushPendingWarnings: () => void;
  /** Drive `watcher.finish()` behind an error boundary, then run `afterFlush` in a
   * `finally` so an internal final-flush error never skips terminal:exit (C-LIFE-10). */
  readonly finishSafely: (afterFlush?: () => void) => void;
};

/**
 * Builds the transcript watcher, routing content-free drop/read-error notices to
 * the session's warning sink. Notices seen before `getSink()` resolves are held in
 * `pending`; both `route` and the returned `flushPendingWarnings` drain them, so a
 * lone early notice still surfaces once the caller flushes post-construction.
 */
export function createCodexTranscriptWatcher(
  elwoodSessionId: string,
  emitter: TypedEmitter<CodexEventMap>,
  getSink: () => TranscriptWarningSink | undefined,
  getSession?: () => { readonly turnCommit: CodexTurnCommit } | undefined,
): WiredCodexTranscriptWatcher {
  const warnings = createTranscriptWarningRouter(getSink);
  let deliveryDepth = 0;
  function duringDelivery(work: () => void): void {
    deliveryDepth += 1;
    try {
      work();
    } finally {
      deliveryDepth -= 1;
    }
  }
  const route = (warning: Parameters<typeof warnings.route>[0]) =>
    duringDelivery(() => warnings.route(warning));
  const flushPendingWarnings = () => duringDelivery(warnings.flushPendingWarnings);
  const reported = new Set<"codex:transcript" | "activity">();
  const reportListenerError = (channel: "codex:transcript" | "activity") => {
    if (reported.has(channel)) return;
    reported.add(channel);
    // Run warning callbacks after the current scan/flush. A callback may stop
    // the session synchronously, so it must not interrupt paired record delivery.
    queueMicrotask(() =>
      route({
        elwoodSessionId,
        agent: "codex",
        source: "terminal",
        code: "transcript_listener_error",
        severity: "warning",
        message: "Codex transcript listener failed; remaining transcript delivery continues.",
        channel,
        raw: `transcript_listener_error channel=${channel}`,
      }),
    );
  };
  const reportFailureRejection = () => reportListenerError("activity");
  // TypedEmitter fans out to all listeners before rethrowing. Contain each channel
  // separately so one consumer cannot suppress the projection or stop later polls.
  function deliver<K extends "codex:transcript" | "activity">(channel: K, event: CodexEventMap[K]) {
    try {
      emitter.emit(channel, event);
    } catch {
      reportListenerError(channel);
    } finally {
      observation.sessionActivityInputs.delete(event);
    }
  }
  const clipboardCopies = new CodexClipboardCopies();
  function observeLive(item: unknown): void {
    clipboardCopies.observe(item);
    const session = getSession?.();
    if (!session) return;
    session.turnCommit.observe(item);
    try {
      confirmCodexRejection(session, item);
    } catch {
      reportListenerError("codex:transcript");
    }
  }
  const usageLimits = new CodexUsageLimitObserver();
  const watcher = new CodexTranscriptWatcher(
    elwoodSessionId,
    (event, isReplay, matchesNativeSession) =>
      duringDelivery(() => {
        const authorizesSessionActions = matchesNativeSession && !isReplay;
        if (authorizesSessionActions) observeLive(event.item);
        const projected = activity.activityFromCodexTranscript(event);
        const failure = codexTurnFailureActivity(event);
        observation.setSessionActivityInput(projected, authorizesSessionActions);
        if (failure) observation.setSessionActivityInput(failure, authorizesSessionActions);
        const rejectedQuota = authorizesSessionActions
          ? usageLimits.observe(event.item)
          : undefined;
        const quotaWarning = rejectedQuota && codexUsageLimitWarning(event, rejectedQuota);
        deliver("codex:transcript", event);
        deliver("activity", projected);
        if (quotaWarning) route(quotaWarning);
        if (failure) {
          emitter.observeRejections(reportFailureRejection, () => deliver("activity", failure));
        }
      }),
    {
      onDrop: (notice) => route(codexDropWarning(notice)),
      onReadError: (notice) => route(codexReadErrorWarning(notice)),
      onPollError: (error) => route(codexPollStoppedWarning(elwoodSessionId, error)),
    },
  );
  // C-LIFE-10: drive the FINAL flush behind an error boundary, then run `afterFlush`
  // (terminal:exit emission, status, reap) in a `finally` so an internal drain
  // error cannot skip terminal:exit. A flush failure is contained and surfaced as
  // a bounded `transcript_poll_stopped` diagnostic phase-labelled `final_flush` (so lost
  // trailing shutdown activity is distinguishable from a live poll failure). Mirrors Claude.
  const finishSafely = (afterFlush: () => void = () => undefined) => {
    if (deliveryDepth > 0) {
      // A listener can synchronously stop the PTY. Let the bounded scan deliver
      // every record it already read before finalizing the watcher and session.
      queueMicrotask(() => finishSafely(afterFlush));
      return;
    }
    try {
      watcher.finish();
    } catch (error) {
      try {
        route(codexPollStoppedWarning(elwoodSessionId, error, "final_flush"));
      } catch {} // a diagnostic-listener bug must not block lifecycle completion
    } finally {
      // The CLI has exited and the flush has read its last records: remove the image
      // copies they named, and report one that stays, before finishing the exit (C-API-46).
      clipboardCopies.removeAll((failure) => {
        // `route` contains a throwing listener, so the exit always finishes.
        if (failure !== undefined) route(imageCopyRemovalFailedWarning(elwoodSessionId, failure));
        afterFlush();
      });
    }
  };
  const seedResume: WiredCodexTranscriptWatcher["seedResume"] = (
    { sessionDir, stateOwnership },
    nativeSessionId,
    includeModel,
  ) => {
    if (!nativeSessionId) return undefined;
    try {
      const path = loadCodexRolloutPath(sessionDir, nativeSessionId, stateOwnership.readFile);
      if (path === undefined) return undefined;
      const cursor = seedCodexResumeCursor(path, nativeSessionId, includeModel);
      if (cursor !== undefined) {
        watcher.seedResume(cursor);
        if (cursor.modelReadFailed) route(codexResumeModelReadFailedWarning(elwoodSessionId));
        return cursor.model;
      }
    } catch {
      // Invalid optional state leaves the ordinary authenticated hook path available.
    }
    route(codexRolloutLocatorUnavailableWarning(elwoodSessionId));
    return undefined;
  };
  return { watcher, duringDelivery, flushPendingWarnings, finishSafely, seedResume };
}
