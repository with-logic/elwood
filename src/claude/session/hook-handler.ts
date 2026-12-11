/** Dispatch Claude hooks and their activity, readiness and turn evidence (PRD §§5.2–5.4, 6, 8). */
import type { BridgeProcessResult } from "../../bridge/types.ts";
import * as activity from "../../core/activity/index.ts";
import { BashPermissionCalls } from "../../core/activity/permission-call.ts";
import { freezeHookEvent } from "../../core/freeze-hook-event.ts";
import { type HookObservation, hookObservationBoundary } from "../../core/hook-observation.ts";
import { subagentObservation } from "../../core/stats/subagents.ts";
import type { TurnStateWatcher } from "../../core/turn-state.ts";
import type { ClaudeEventMap, StartClaudeOptions } from "../../core/types.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import type { InitialReady } from "../../runtime/readiness/initial-ready.ts";
import type { SessionRecord } from "../../state/store.ts";
import { isBlock, requestHook } from "../hooks/dispatch.ts";
import type { ClaudeHookEvent } from "../hooks/index.ts";
import { claudeTurnFailureActivity } from "../hooks/stop-failure.ts";
import { normalizeClaudeHookEvent } from "../normalize.ts";
import { claudePasteEnvelopeId, claudeSubmitPresentation } from "../pasted-content.ts";
import { captureQuestionHook, type PublishQuestionHook } from "../questions/hook-decisions.ts";
import { serializeHookResult } from "../serialize.ts";
import type { ClaudeTranscriptWatcher } from "../transcript/index.ts";
import type { ClaudeSessionImpl } from "./instance.ts";
import { captureClaudeTurnEndBoundary } from "./native-turns/end-boundary.ts";
import {
  afterCommittedQuestionResults,
  associateClaudePrompt,
  publishClaudeHookActivity,
  withClaudeStopBoundary,
} from "./prompt-activity.ts";

/** Session and turn watcher are assigned after construction of the bridge. */
export type ClaudeHookHandlerDeps = {
  readonly record: SessionRecord;
  readonly options: StartClaudeOptions;
  readonly emitter: TypedEmitter<ClaudeEventMap>;
  readonly transcriptWatcher: Pick<
    ClaudeTranscriptWatcher,
    "scan" | "observeUserPromptHook" | "deferTaskPrompt"
  >;
  readonly ready: InitialReady;
  readonly sessionStarted: () => void;
  readonly getSession: () => ClaudeSessionImpl | undefined;
  readonly getTurnWatcher: () => TurnStateWatcher;
  readonly observeHookTranscript: (event: ClaudeHookEvent) => void;
  readonly withQuestionHook?: PublishQuestionHook;
};

/** Builds the async hook-message handler passed to the Claude hook bridge factory. */
export function buildClaudeHookHandler(
  deps: ClaudeHookHandlerDeps,
): (input: unknown) => Promise<BridgeProcessResult> {
  const { record, options, emitter, transcriptWatcher, ready } = deps;
  const bashPermissionCalls = new BashPermissionCalls("claude");
  return async (input: unknown): Promise<BridgeProcessResult> => {
    const event = freezeHookEvent(normalizeClaudeHookEvent(input));
    const session = deps.getSession();
    if (event.hook_event_name === "UserPromptSubmit") session?.observeClaudeSubmit(event);
    return await withClaudeStopBoundary(event, session ?? record, () => observeAndRequest(event));
  };
  function publish(
    event: ClaudeHookEvent,
    observation: HookObservation,
    publishQuestionHook: (publish: () => void) => void,
  ) {
    const toolUseId = bashPermissionCalls.observe(event);
    const native = activity.activityFromClaudeHook(record.elwoodSessionId, event, toolUseId);
    const observe = () => observation.run("transcript", () => deps.observeHookTranscript(event));
    const submit = event.hook_event_name === "UserPromptSubmit";
    const pasteEnvelopeId = submit ? claudePasteEnvelopeId(event.session_id) : undefined;
    const projected =
      native.kind === "user_message"
        ? {
            ...native,
            agent: "claude" as const,
            ...claudeSubmitPresentation(event, native.text, pasteEnvelopeId),
          }
        : native;
    const hasText = projected.kind === "user_message";
    const turnId = projected.turnId;
    let show = true;
    let queuedOriginTurnId: string | undefined;
    const note = () =>
      observation.run("transcript", () => {
        if (submit && turnId !== undefined) {
          const emitHookMessage = transcriptWatcher.observeUserPromptHook({
            path: event.transcript_path,
            turnId,
            hasText,
            prompt: event.prompt,
            pasteEnvelopeId,
            onQueuedReplay: (originTurnId) => {
              queuedOriginTurnId = originTurnId;
            },
          });
          if (hasText) show = emitHookMessage;
        }
      });
    // Register nonblank text before scanning so its transcript copy stays deduplicated.
    // Publish a blank native submit first because recording its ID can immediately recover text.
    const recoverAfterHook = submit && !hasText;
    if (!recoverAfterHook) note();
    const output = submit
      ? associateClaudePrompt(deps.getSession(), event, projected, show, queuedOriginTurnId)
      : projected;
    // Transcript scans can notify the host synchronously. Associate before it can take input.
    if (!recoverAfterHook) observe();
    observation.run("hook", () => emitter.emit("hook", event));
    const emit = (message: activity.ElwoodActivityEvent) =>
      observation.run("activity", () =>
        publishQuestionHook(() => emitter.emit("activity", message)),
      );
    const deferred = show
      ? publishClaudeHookActivity(event, output, transcriptWatcher, emit)
      : undefined;
    if (recoverAfterHook) {
      note();
      observe();
    }
    return deferred;
  }
  async function observeAndRequest(event: ClaudeHookEvent): Promise<BridgeProcessResult> {
    const boundary = captureClaudeTurnEndBoundary(event, deps.getSession());
    const observation = hookObservationBoundary(emitter, record.elwoodSessionId, "claude");
    const question = captureQuestionHook(event, deps.withQuestionHook);
    const finishDeferred = publish(event, observation, question.publish);
    if (event.hook_event_name === "StopFailure") {
      observation.run("activity", () =>
        emitter.emit("activity", claudeTurnFailureActivity(record.elwoodSessionId, event)),
      );
      observation.run("activity", () => boundary?.questionTurnEnd?.finish());
    }
    // Only the dispatcher, which fails open rather than throw, runs before the answer is recorded.
    const answerGuidance = deps.getSession()?.recordGuidanceHook(event);
    const outcome = await requestHook(
      {
        hasListeners: (name) => emitter.hasListeners(name),
        requestWithProvenance: (name, payload) => emitter.requestWithProvenance(name, payload),
        emit: (name, payload) =>
          observation.run(name === "hookError" ? "hook_error" : "activity", () =>
            emitter.emit(name, payload),
          ),
      },
      event,
      options.hookTimeoutMs ?? 25_000,
      record.elwoodSessionId,
    );
    const blocked = isBlock(outcome.result);
    observation.run("lifecycle", () => answerGuidance?.(blocked));
    const completingStop = boundary && event.hook_event_name === "Stop" && !blocked;
    const serialized = serializeHookResult(event.hook_event_name, outcome.result);
    // SessionStart can precede the transcript. Persist the resume ID on accepted submit (C-CLAUDE-08).
    if (event.hook_event_name === "UserPromptSubmit" && !blocked)
      observation.run("lifecycle", () =>
        deps.getSession()?.rememberClaudeSessionId(event.session_id),
      );
    const pendingStop = completingStop
      ? {
          renderReceived: boundary.renderReceived,
          finish: afterCommittedQuestionResults(
            transcriptWatcher,
            observation,
            boundary.startClosingQuestions(),
            () => boundary.finishStop(() => deps.getTurnWatcher().arm(), observation),
          ),
        }
      : undefined;
    observation.run("activity", () => {
      const result = activity.activityFromHookResult(
        "claude",
        record.elwoodSessionId,
        event.hook_event_name,
        outcome.result,
        outcome.failedOpen,
        subagentObservation(event, blocked, deps.getSession()?.closing.signal),
      );
      emitter.emit("activity", result);
    });
    observation.run("lifecycle", () =>
      deps.getSession()?.observeClaudeTurnOutcome(event, outcome.result),
    );
    observation.run("activity", () => question.settle(outcome.result));
    if (event.hook_event_name === "InstructionsLoaded")
      observation.run("lifecycle", () => ready.mark());
    if (
      event.hook_event_name === "SessionStart" &&
      (event.source === "startup" || event.source === "resume")
    )
      observation.run("lifecycle", deps.sessionStarted);
    if (pendingStop) {
      await pendingStop.renderReceived();
      // Diagnostic callbacks may submit input; report before comparing physical generations.
      observation.report();
      pendingStop.finish();
    }
    if (event.hook_event_name === "StopFailure") await boundary?.afterFailure(observation);
    finishDeferred?.(blocked);
    observation.report();
    return serialized;
  }
}
export { buildClaudeHookErrorHandler } from "./hook-error-handler.ts";
