/** Bound and correlate native Codex permission invocation keys (PRD §7A.3). */
import { isRecord } from "../../../core/predicates.ts";
import type { CodexHookEvent, CodexToolEvent } from "../../hooks/index.ts";
import { isNativeQuestionTool } from "../../questions/records.ts";

// Keep hook variants distinct before the bridge normalizes native tool names and malformed paths.
type NativeFields<Event> = Event extends CodexToolEvent
  ? Omit<Event, "tool_name" | "transcript_path"> & { readonly tool_name: string }
  : Omit<Event, "transcript_path">;
export type RawApprovalHook = NativeFields<CodexHookEvent> & { readonly transcript_path?: unknown };

/** Native questions have a separate input gate. */
export function permissionTool(event: RawApprovalHook, inferredToolUseId?: string) {
  if (!("tool_name" in event) || isNativeQuestionTool(event.tool_name)) return;
  const key = invocationKey(event.tool_name, event.tool_use_id ?? inferredToolUseId);
  return { turnId: event.turn_id, hook: event.hook_event_name, key };
}

export type PermissionTool = NonNullable<ReturnType<typeof permissionTool>>;

const maxInvocationFieldCodeUnits = 256;
// Tool names disambiguate reused IDs across tools. Bound both native strings before retaining them.
function invocationKey(toolName: string, toolUseId: unknown): string | undefined {
  if (typeof toolUseId !== "string" || !toolUseId || !toolName) return;
  if (
    toolUseId.length > maxInvocationFieldCodeUnits ||
    toolName.length > maxInvocationFieldCodeUnits
  )
    return;
  return JSON.stringify([toolName, toolUseId]);
}

export type PermissionInvocations = Map<
  string,
  "pre_only" | "requested_or_completed" | "ambiguous"
>;

const maxInvocationHistory = 256;

// Completion has no generation on the wire. Once a key is reused, only a turn ending
// can retire its newer approval. New keys beyond the history limit use the same fallback.
export function observeInvocation(
  invocations: PermissionInvocations,
  key: string | undefined,
  phase: "pre" | "request" | "complete",
) {
  if (!key) return;
  const previous = invocations.get(key);
  if (previous === "ambiguous" || (!previous && invocations.size >= maxInvocationHistory)) return;
  // PreToolUse can lead into a request. A second start, or a request after
  // a request/completion, gives this key more than one possible owner.
  const repeatedStart = phase === "pre" && previous !== undefined;
  const repeatedRequest = phase === "request" && previous === "requested_or_completed";
  if (repeatedStart || repeatedRequest) {
    invocations.set(key, "ambiguous");
    return;
  }
  invocations.set(key, phase === "pre" ? "pre_only" : "requested_or_completed");
  return key;
}

/** A native CommandExecution completion can retire only a Bash invocation. */
export function rolloutCommandKey(payload: Readonly<Record<string, unknown>>): string | undefined {
  const item = payload["item"];
  if (
    payload["type"] !== "item_completed" ||
    !isRecord(item) ||
    item["type"] !== "CommandExecution"
  )
    return;
  const status = item["status"];
  if (status !== "declined" && status !== "completed" && status !== "failed") return;
  return invocationKey("Bash", item["id"]);
}
