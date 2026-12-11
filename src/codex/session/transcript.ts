/** Wire verified Codex rollout delivery, diagnostics, and the terminal exit barrier (§5.4/§5.7). */
import * as activity from "../../core/activity/index.ts";
import * as observation from "../../core/activity/session-observation.ts";
import { createTranscriptObservation } from "../../core/transcript/observation.ts";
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
import { rootTurnStartId } from "../transcript/root-turn-start.ts";
import { codexRolloutBoundary } from "../transcript/turn-end.ts";
import { CodexUsageLimitObserver, codexUsageLimitWarning } from "../transcript/usage-limit.ts";
import type { CodexSessionImpl } from "./instance.ts";
import type { CodexEventMap } from "./types.ts";
import {
  codexResumeModelReadFailedWarning,
  codexRolloutLocatorUnavailableWarning,
  codexTranscriptTurnObserverWarning,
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
  readonly deliverTurnObserver: (work: () => void) => void;
  readonly flushPendingWarnings: () => void;
  /** Drive `watcher.finish()` behind an error boundary, then run `afterFlush` in a
   * `finally` so an internal final-flush error never skips terminal:exit (C-LIFE-10). */
  readonly finishSafely: (afterFlush?: () => void) => void;
};

/** Routes transcript diagnostics and buffers them until the session warning sink exists. */
export function createCodexTranscriptWatcher(
  elwoodSessionId: string,
  emitter: TypedEmitter<CodexEventMap>,
  getSink: () => TranscriptWarningSink | undefined,
  getSession?: () => (Pick<CodexSessionImpl, "turnCommit" | "inputConfirmation"> & Partial<Pick<CodexSessionImpl, "observeRolloutBoundary">>) | undefined,
): WiredCodexTranscriptWatcher {
  const warnings = createTranscriptWarningRouter(getSink);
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
  let finished = false;
  const turnObservation = createTranscriptObservation(
    emitter,
    duringDelivery,
    () => finished,
    () => route(codexTranscriptTurnObserverWarning(elwoodSessionId)),
  );
  function observeLive(item: unknown): void {
    clipboardCopies.observe(item);
    const session = getSession?.();
    if (!session) return;
    const rootTurnId = rootTurnStartId(item);
    if (rootTurnId !== undefined)
      turnObservation.deliver(() => session.inputConfirmation.observeVerifiedRootStart(rootTurnId));
    turnObservation.deliver(() => session.turnCommit.observe(item));
    turnObservation.deliver(() => confirmCodexRejection(session, item));
  }
  const usageLimits = new CodexUsageLimitObserver();
  function publishRecord(event: CodexEventMap["codex:transcript"], live: boolean): void {
    const projected = activity.activityFromCodexTranscript(event);
    const failure = codexTurnFailureActivity(event);
    observation.setSessionActivityInput(projected, live);
    if (failure) observation.setSessionActivityInput(failure, live);
    const rejectedQuota = live ? usageLimits.observe(event.item) : undefined;
    const quotaWarning = rejectedQuota && codexUsageLimitWarning(event, rejectedQuota);
    deliver("codex:transcript", event);
    deliver("activity", projected);
    if (quotaWarning) route(quotaWarning);
    if (failure) {
      emitter.observeRejections(reportFailureRejection, () => deliver("activity", failure));
    }
  }
  const watcher = new CodexTranscriptWatcher(
    elwoodSessionId,
    (event, isReplay, matchesNativeSession) =>
      duringDelivery(() => {
        const authorizesSessionActions = matchesNativeSession && !isReplay;
        const boundary = authorizesSessionActions && codexRolloutBoundary(event.item);
        if (boundary && boundary.type === "task_started")
          turnObservation.deliver(() => getSession?.()?.observeRolloutBoundary?.(boundary));
        if (authorizesSessionActions) observeLive(event.item);
        publishRecord(event, authorizesSessionActions);
        if (boundary && boundary.type !== "task_started")
          turnObservation.deliver(() => getSession?.()?.observeRolloutBoundary?.(boundary));
      }),
    {
      onDrop: (notice) => route(codexDropWarning(notice)),
      onReadError: (notice) => route(codexReadErrorWarning(notice)),
      onPollError: (error) => route(codexPollStoppedWarning(elwoodSessionId, error)),
    },
  );
  // C-LIFE-10: drain final records and report pending lifecycle warnings before terminal:exit.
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
      turnObservation.flushPendingWarning();
      finished = true;
      // Remove the image copies named by the last records before finishing the exit (C-API-46).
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
  return { watcher, duringDelivery, flushPendingWarnings, finishSafely, seedResume, deliverTurnObserver: turnObservation.deliver };
}
