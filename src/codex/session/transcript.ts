/**
 * Deliver Codex rollout records and isolate session, transcript and activity observers.
 * Warnings observed before the session exists are buffered until flushPendingWarnings.
 * Implements PRD §5.4/§5.7, C-CODEX-20 and C-LIFE-10.
 */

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
import type { CodexTranscriptEvent } from "../transcript/types.ts";
import { CodexUsageLimitObserver, codexUsageLimitWarning } from "../transcript/usage-limit.ts";
import type { CodexSessionImpl } from "./instance.ts";
import type { CodexEventMap } from "./types.ts";
import {
  codexResumeModelReadFailedWarning,
  codexRolloutLocatorUnavailableWarning,
  codexTranscriptTurnObserverWarning,
  imageCopyRemovalFailedWarning,
} from "./warnings.ts";

type WiredCodexTranscriptWatcher = {
  readonly watcher: CodexTranscriptWatcher;
  readonly seedResume: (
    runtime: Pick<SessionRuntime, "sessionDir" | "stateOwnership">,
    nativeSessionId: string | undefined,
    includeModel: boolean,
  ) => string | undefined;
  /** Keep deferred startup warnings inside the exit-order barrier. */
  readonly duringDelivery: (work: () => void) => void;
  readonly flushPendingWarnings: () => void;
  readonly finishSafely: (afterFlush?: () => void) => void;
};

/** Routes transcript diagnostics and buffers them until the session warning sink exists. */
export function createCodexTranscriptWatcher(
  elwoodSessionId: string,
  emitter: TypedEmitter<CodexEventMap>,
  getSink: () => TranscriptWarningSink | undefined,
  getSession?: () =>
    | Pick<CodexSessionImpl, "turnCommit" | "inputConfirmation" | "approvals">
    | undefined,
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
    // Defer warning callbacks so reentrant shutdown cannot interrupt paired delivery.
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
  // Separate failure boundaries preserve paired delivery and later polls.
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
  function observeLive({ path, item }: CodexTranscriptEvent) {
    clipboardCopies.observe(item);
    const session = getSession?.();
    if (!session) return;
    const rootTurnId = rootTurnStartId(item);
    if (rootTurnId !== undefined)
      turnObservation.deliver(() => session.inputConfirmation.observeVerifiedRootStart(rootTurnId));
    turnObservation.deliver(() => session.turnCommit.observe(item));
    turnObservation.deliver(() => confirmCodexRejection(session, item));
    let ending: (() => void) | undefined;
    turnObservation.deliver(() => {
      ending = session.approvals?.record(path, item);
    });
    return ending;
  }
  const usageLimits = new CodexUsageLimitObserver();
  const watcher = new CodexTranscriptWatcher(
    elwoodSessionId,
    (event, isReplay, matchesNativeSession) =>
      duringDelivery(() => {
        const authorizesSessionActions = matchesNativeSession && !isReplay;
        const ending = authorizesSessionActions ? observeLive(event) : undefined;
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
        if (failure)
          emitter.observeRejections(reportFailureRejection, () => deliver("activity", failure));
        if (ending) turnObservation.deliver(ending);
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
      // Defer reentrant shutdown until the current scan has delivered its records.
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
