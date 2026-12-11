/**
 * Registers and dispatches Codex hook handlers on a session emitter.
 * Implements PRD §5.7, §7A.2 (tool-keyed `PreToolUse` handlers; the `unknown`
 * handler receives only `mcp__*` / `unknown:*` tools), and §7A.3 (an unblocked
 * `Stop` reads the committed turn with a bounded per-pass scan before readiness).
 */
import * as activity from "../../core/activity/index.ts";
import type { BashPermissionCalls } from "../../core/activity/permission-call.ts";
import { codexApiUserActivity } from "../../core/activity/prompt-presentation.ts";
import { freezeHookEvent } from "../../core/freeze-hook-event.ts";
import { hookObservationBoundary } from "../../core/hook-observation.ts";
import { isRecord } from "../../core/predicates.ts";
import { confirmNativeBoundary } from "../../core/simple/native-boundary.ts";
import { recordNativeTurn } from "../../core/simple/submission-context.ts";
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
    // The `unknown` handler is typed for `mcp__*` / `unknown:*` tools only, so a known
    // command tool with no per-tool handler resolves to no decision rather than being
    // routed into a handler whose parameter type it does not satisfy (§7A.2).
    // Both lookups are OWN-property only, matching Claude routing: a tool named for an
    // inherited member (`toString`, `constructor`, anything on Object.prototype, or a
    // key a caller put on the handler object's prototype) must not reach a handler the
    // caller never registered for it (C-HOOK-19).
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
  const event = freezeHookEvent(normalizeCodexHookEvent(input as CodexHookEvent));
  const permissionToolUseId = bashPermissionCalls?.observe(event);
  const scope = { session: session ?? record, hookName: event.hook_event_name };
  return await withStopInput(
    event.hook_event_name === "Stop" && session
      ? { ...scope, ownsRenderedInput: () => session.ownsPromptStop(event) }
      : scope,
    () => observeAndRequest(event, emitter, options, record, session, permissionToolUseId),
  );
}

async function observeAndRequest(
  event: CodexHookEvent,
  emitter: TypedEmitter<CodexEventMap>,
  options: StartCodexOptions,
  record: SessionRecord,
  session?: CodexSessionImpl,
  permissionToolUseId?: string,
) {
  const submissionGenerationUnchanged =
    event.hook_event_name === "Stop"
      ? session?.stopCompletion.captureSubmissionGeneration()
      : undefined;
  const turnCommit = () =>
    session?.acceptsRolloutSession(event.session_id) ? session.turnCommit : undefined;
  // Before any observer runs: one may stop the session at once, and Codex records the
  // turn's end only after this hook returns (C-LIFE-13).
  if (event.hook_event_name === "Stop" && event.transcript_path)
    turnCommit()?.expect(event.turn_id);
  const observation = hookObservationBoundary(emitter, record.elwoodSessionId, "codex");
  observation.run("transcript", () => session?.observeTranscript(event));
  if (event.hook_event_name === "SessionStart") {
    session?.captureSessionStartMetadata(event);
    // Codex's authoritative pre-input readiness signal: release the first queued
    // message here, not on the boot-time composer placeholder (C-API-28).
    // The actual ready transition can be deferred by a startup hold; its own
    // boundary retains C-API-42's synchronous fallback and catches rejections.
    session?.markInitialReadyFromHook(observation);
  }
  if (session && event.hook_event_name === "UserPromptSubmit") {
    recordNativeTurn(session, event.turn_id);
    session.observePromptSubmit(event);
  }
  const prompt =
    event.hook_event_name === "UserPromptSubmit"
      ? session?.promptSubmissions?.observeNativeSubmit({
          turnId: event.turn_id,
          nativePrompt: event.prompt,
        })
      : undefined;
  observation.run("hook", () => emitter.emit("hook", event));
  observation.run("activity", () => {
    const projected =
      event.hook_event_name === "UserPromptSubmit" && prompt
        ? codexApiUserActivity(record.elwoodSessionId, event, prompt)
        : activity.activityFromCodexHook(record.elwoodSessionId, event, permissionToolUseId);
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
  // A blocked Stop continues the turn, so no end record is coming.
  if (event.hook_event_name === "Stop" && blocked) turnCommit()?.release(event.turn_id);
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
  if (event.hook_event_name === "Stop" && !blocked) {
    // A bounded per-pass scan (like Claude's): the terminal drain budget is reserved
    // for finish(), so hundreds of turns never exhaust it into false backlog drops.
    observation.run("transcript", () => session?.scanTranscript());
    // Diagnostic callbacks may submit input; report before comparing physical generations.
    observation.report();
    // Guidance may steer the current turn; every physical submission supersedes this Stop.
    if (submissionGenerationUnchanged?.() ?? true)
      observation.run("lifecycle", () => {
        if (session)
          confirmNativeBoundary(session, {
            kind: "stop",
            turnId: event.turn_id,
            signal: event.last_assistant_message ?? "",
          });
        if (session?.ownsPromptStop(event)) session.submitEvidence("hook_turn_ended");
      });
  }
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
