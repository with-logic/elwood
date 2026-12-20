/** Dispatch Codex tool-keyed hooks and scan the committed turn before an unblocked Stop (PRD §§5.7, 7A.2–3). */
import * as activity from "../../core/activity/index.ts";
import type { BashPermissionCalls } from "../../core/activity/permission-call.ts";
import { codexApiUserActivity } from "../../core/activity/prompt-presentation.ts";
import { freezeHookEvent } from "../../core/freeze-hook-event.ts";
import { hookObservationBoundary } from "../../core/hook-observation.ts";
import { isRecord } from "../../core/predicates.ts";
import { confirmNativeBoundary } from "../../core/simple/native-boundary.ts";
import { subagentObservation } from "../../core/stats/subagents.ts";
import { withStopInput, withStopInputNotification } from "../../core/stop-input.ts";
import type { HookErrorEvent } from "../../core/types.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import type { SessionRecord } from "../../state/store.ts";
import { isCodexBlock, requestCodexHook } from "../hooks/dispatch.ts";
import type { CodexHookEvent } from "../hooks/index.ts";
import { serializeCodexHookResult } from "../hooks/serialize.ts";
import { isKnownCommandTool, normalizeCodexHookEvent } from "../hooks/validate.ts";
import type { CodexSessionImpl } from "./instance.ts";
import type {
  CodexEventHandler,
  CodexEventMap,
  CodexEventName,
  StartCodexOptions,
} from "./types.ts";

export function registerInitialHooks(
  emitter: TypedEmitter<CodexEventMap>,
  handlers: StartCodexOptions["hooks"],
): void {
  if (!handlers) return;
  for (const [name, handler] of Object.entries(handlers)) {
    emitter.listen(
      `hook:${name}` as CodexEventName,
      hookHandler(name, handler),
      typeof handler === "function" ? "event" : "tool-keyed",
    );
  }
}

function hookHandler(name: string, handler: unknown): CodexEventHandler<CodexEventName> {
  if (typeof handler === "function") return handler as CodexEventHandler<CodexEventName>;
  if (name !== "PreToolUse" || !isRecord(handler)) return () => undefined;
  return ((event: unknown) => {
    const toolName =
      isRecord(event) && typeof event["tool_name"] === "string" ? event["tool_name"] : "";
    // Known command tools never reach the unknown handler. Both lookups require an own
    // property so inherited names cannot invoke an unregistered handler (C-HOOK-19).
    const toolHandler =
      (Object.hasOwn(handler, toolName) ? handler[toolName] : undefined) ??
      (isKnownCommandTool(toolName) || !Object.hasOwn(handler, "unknown")
        ? undefined
        : handler["unknown"]);
    return typeof toolHandler === "function" ? toolHandler(event) : undefined;
  }) as CodexEventHandler<CodexEventName>;
}

export async function dispatchHook(
  input: unknown,
  emitter: TypedEmitter<CodexEventMap>,
  options: StartCodexOptions,
  record: SessionRecord,
  session?: CodexSessionImpl,
  bashPermissionCalls?: BashPermissionCalls,
) {
  const raw = input as CodexHookEvent;
  const event = freezeHookEvent(normalizeCodexHookEvent(raw));
  const hookMetadata = {
    raw,
    toolUseId: bashPermissionCalls?.observe(event),
    malformedPath: raw.transcript_path !== event.transcript_path,
  };
  return await withStopInput({ hookName: event.hook_event_name, session: session ?? record }, () =>
    observeAndRequest(event, emitter, options, record, session, hookMetadata),
  );
}

async function observeAndRequest(
  event: CodexHookEvent,
  emitter: TypedEmitter<CodexEventMap>,
  options: StartCodexOptions,
  record: SessionRecord,
  session: CodexSessionImpl | undefined,
  hookMetadata: { raw: CodexHookEvent; toolUseId: string | undefined; malformedPath: boolean },
) {
  const stop = event.hook_event_name === "Stop" ? event : undefined;
  if (stop && !("agent_id" in stop) && session?.acceptsRolloutSession(stop.session_id))
    session.inputConfirmation.revokeUncheckedRecovery();
  const stopHold = stop && session?.captureStop(stop);
  const turnCommit = () =>
    session?.acceptsRolloutSession(event.session_id) ? session.turnCommit : undefined;
  // Arm the latch before observers, since Codex records completion after Stop returns (C-LIFE-13).
  if (stop?.transcript_path) turnCommit()?.expect(stop.turn_id);
  const observation = hookObservationBoundary(emitter, record.elwoodSessionId, "codex");
  // Bind the authenticated submit before approval tracking resolves its ledger owner.
  const submitting =
    event.hook_event_name === "UserPromptSubmit" && !("agent_id" in event)
      ? session?.observePromptSubmit(event)
      : undefined;
  let settle: ReturnType<NonNullable<CodexSessionImpl["approvals"]>["hook"]>;
  observation.run("lifecycle", () => {
    settle = session?.approvals?.hook(hookMetadata.raw, hookMetadata.toolUseId);
  });
  // Subagent hooks can name their own rollout under the parent's session_id.
  if (!("agent_id" in event))
    observation.run("transcript", () =>
      session?.observeTranscript(event, hookMetadata.malformedPath),
    );
  if (event.hook_event_name === "SessionStart") {
    session?.captureSessionStartMetadata(event, observation);
    session?.markInitialReadyFromHook(observation);
  }
  const prompt =
    event.hook_event_name === "UserPromptSubmit" && submitting && session
      ? session.promptSubmissions?.observeNativeSubmit({
          ...session.sharedTurnEchoes.submit(event, session.rootNativeSessionId()),
          queued: submitting === "queued",
        })
      : undefined;
  observation.run("hook", () => emitter.emit("hook", event));
  observation.run("activity", () => {
    const projected =
      event.hook_event_name === "UserPromptSubmit" && prompt
        ? codexApiUserActivity(record.elwoodSessionId, event, prompt)
        : activity.activityFromCodexHook(record.elwoodSessionId, event, hookMetadata.toolUseId);
    emitter.emit("activity", projected);
  });
  const outcome = await requestCodexHook(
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
  const serialized = serializeCodexHookResult(event.hook_event_name, outcome.result);
  const blocked = isCodexBlock(outcome.result);
  if (stop && blocked) turnCommit()?.release(stop.turn_id);
  observation.run("activity", () =>
    emitter.emit(
      "activity",
      activity.activityFromHookResult(
        "codex",
        record.elwoodSessionId,
        event.hook_event_name,
        outcome.result,
        outcome.failedOpen,
        subagentObservation(event, blocked, session?.closing.signal),
      ),
    ),
  );
  if (event.hook_event_name !== "Stop") {
    observation.run("lifecycle", () => settle?.(outcome.result));
  } else if (!blocked) {
    // Reserve the terminal drain budget for finish(), even after hundreds of turns.
    observation.run("transcript", () => session?.scanTranscript());
    // Diagnostic callbacks may submit input before the Stop checks its owner.
    observation.report();
    if (session && stopHold)
      observation.run("lifecycle", () => {
        const before = stopHold();
        if (before) return session.ignoreStop(before);
        const approval = settle?.(outcome.result);
        if (approval === false) return;
        if (typeof approval === "string") return session.ignoreStop(approval);
        const signal = event.last_assistant_message ?? "";
        confirmNativeBoundary(session, { kind: "stop", turnId: event.turn_id, signal });
        const after = stopHold();
        if (after) session.ignoreStop(after);
        else session.settleOwnedStop(() => !stopHold());
      });
  }
  session?.retryHeldEnd?.();
  observation.report();
  return serialized;
}
/** Contains bridge diagnostics under the same hook notification policy. */
export function buildCodexHookErrorHandler(
  record: SessionRecord,
  emitter: TypedEmitter<CodexEventMap>,
  getSession?: () => CodexSessionImpl | undefined,
): (event: Omit<HookErrorEvent, "elwoodSessionId">) => void {
  return (event) =>
    withStopInputNotification(
      { hookName: event.hookEventName, session: getSession?.() ?? record },
      () => {
        const hookError = { elwoodSessionId: record.elwoodSessionId, ...event };
        const observation = hookObservationBoundary(emitter, record.elwoodSessionId, "codex");
        observation.run("hook_error", () => emitter.emit("hookError", hookError));
        observation.run("activity", () =>
          emitter.emit("activity", activity.activityFromHookError("codex", hookError)),
        );
        observation.report();
      },
    );
}
