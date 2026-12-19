/** Bound and correlate native Codex permission invocation keys (PRD §7A.3). */
import { isRecord } from "../../../core/predicates.ts";

import type { CodexHookEvent } from "../../hooks/index.ts";
import { isNativeQuestionTool } from "../../questions/records.ts";

/** Native questions have a separate input gate. */
export function permissionTool(event: CodexHookEvent) {
  const name = event.hook_event_name;
  if (name === "PreToolUse" || name === "PostToolUse" || name === "PermissionRequest")
    return isNativeQuestionTool(event.tool_name) ? undefined : event;
  return undefined;
}

const maxInvocationFieldCodeUnits = 256;
// Tool names disambiguate reused IDs across tools. Bound both native strings before retaining them.
export function invocationKey(toolName: string, toolUseId: unknown): string | undefined {
  if (typeof toolUseId !== "string" || !toolUseId) return;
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
