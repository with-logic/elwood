/** Link a Bash permission hook to its live PreToolUse invocation (PRD §5.4, C-API-12). */
import type { ClaudeHookEvent } from "../../claude/hooks/index.ts";
import type { CodexHookEvent } from "../../codex/hooks/index.ts";
import { isRecord } from "../predicates.ts";
import type { ElwoodAgentKind } from "./index.ts";

type Input = Readonly<Record<string, unknown>>;
type Call = { id: string; input: Input };

export class PermissionCall {
  private turn: { session: string; path: string; id: string } | undefined;
  // undefined = no outstanding Bash call; null = ambiguous until the next turn.
  private pending: Call | null | undefined;

  private readonly agent: ElwoodAgentKind;
  constructor(agent: ElwoodAgentKind) {
    this.agent = agent;
  }

  observe(event: ClaudeHookEvent | CodexHookEvent): string | undefined {
    const { hook_event_name: name, session_id: session, transcript_path: path } = event;
    if ("agent_id" in event) return;
    const id =
      this.agent === "claude"
        ? "prompt_id" in event && event["prompt_id"]
        : "turn_id" in event && event.turn_id;
    if (name === "UserPromptSubmit") {
      // Same-turn guidance may arrive while Bash is still waiting for a decision.
      if (this.turn?.id === id && this.turn?.session === session && this.turn?.path === path)
        return;
      this.turn =
        typeof id === "string" && id && session && path ? { session, path, id } : undefined;
      this.pending = undefined;
      return;
    }
    if (
      !this.turn ||
      this.turn.id !== id ||
      this.turn.session !== session ||
      this.turn.path !== path
    )
      return;
    if (name === "Stop" || name === "StopFailure") {
      this.turn = undefined;
      this.pending = undefined;
      return;
    }
    return this.observeTool(event);
  }

  private observeTool(event: ClaudeHookEvent | CodexHookEvent) {
    const name = event.hook_event_name;
    if (!("tool_name" in event) || event.tool_name !== "Bash") return;
    const toolId = event.tool_use_id;
    if (name === "PreToolUse") {
      this.pending =
        this.pending === undefined &&
        typeof toolId === "string" &&
        toolId &&
        isRecord(event.tool_input)
          ? { id: toolId, input: event.tool_input }
          : null;
      return;
    }
    const call = this.pending;
    if (!call) return;
    if (name === "PostToolUse" || name === "PostToolUseFailure" || name === "PermissionDenied") {
      if (call.id === toolId) this.pending = undefined;
      return;
    }
    if (name !== "PermissionRequest" || toolId !== undefined || !isRecord(event.tool_input)) return;
    if (sameBashInput(call.input, event.tool_input, this.agent)) return call.id;
    return;
  }
}

// Bash inputs in the observed CLIs are flat JSON. Unknown nested data stays uncorrelated.
// Codex alone adds its escalation justification as a description on the request.
function sameBashInput(pre: Input, request: Input, agent: ElwoodAgentKind): boolean {
  if (typeof pre["command"] !== "string" || !Object.hasOwn(request, "command")) return false;
  const keys = Object.keys(pre);
  const addedDescription =
    agent === "codex" &&
    !Object.hasOwn(pre, "description") &&
    typeof request["description"] === "string";
  return (
    Object.keys(request).length === keys.length + Number(addedDescription) &&
    keys.every(
      (key) =>
        Object.hasOwn(request, key) &&
        (pre[key] === null || typeof pre[key] !== "object") &&
        pre[key] === request[key],
    )
  );
}
