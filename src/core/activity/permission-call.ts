/** Link a Bash permission hook to its live PreToolUse invocation (PRD §5.4, C-API-12). */
import type { ClaudeHookEvent } from "../../claude/hooks/index.ts";
import type { CodexHookEvent } from "../../codex/hooks/index.ts";
import { isRecord } from "../predicates.ts";
import type { ElwoodAgentKind } from "./index.ts";

type Input = Readonly<Record<string, unknown>>;
type Turn = { nativeSessionId: string; transcriptPath: string; turnId: string };

export class BashPermissionCalls {
  private turn: Turn | undefined;
  // An unidentified invocation or a reused live ID cannot be retired by a completion hook.
  // Discard all candidates on overflow rather than retaining inputs or inferring a false match.
  private readonly calls = new Map<string, Input>();
  private uncertain = false;

  private readonly agent: ElwoodAgentKind;
  constructor(agent: ElwoodAgentKind) {
    this.agent = agent;
  }

  /** One instance per bridge. Feed validated hooks in arrival order, before callers run.
   * Only an ID-less Bash PermissionRequest can return its sole matching live call's ID. */
  observe(event: ClaudeHookEvent | CodexHookEvent): string | undefined {
    const {
      hook_event_name: name,
      session_id: nativeSessionId,
      transcript_path: transcriptPath,
    } = event;
    if ("agent_id" in event) return;
    const turnId =
      this.agent === "claude"
        ? "prompt_id" in event && event["prompt_id"]
        : "turn_id" in event && event.turn_id;
    const matchesCurrentTurn =
      this.turn !== undefined &&
      this.turn.turnId === turnId &&
      this.turn.nativeSessionId === nativeSessionId &&
      this.turn.transcriptPath === transcriptPath;
    if (name === "UserPromptSubmit") {
      if (!matchesCurrentTurn)
        this.reset(
          typeof turnId === "string" && turnId && nativeSessionId && transcriptPath
            ? { turnId, nativeSessionId, transcriptPath }
            : undefined,
        );
      return;
    }
    if (!matchesCurrentTurn) return;
    if (name === "Stop" || name === "StopFailure") {
      this.reset(undefined);
      return;
    }
    return this.observeTool(event);
  }

  private reset(turn: Turn | undefined) {
    this.turn = turn;
    this.calls.clear();
    this.uncertain = false;
  }

  private observeTool(event: ClaudeHookEvent | CodexHookEvent) {
    const name = event.hook_event_name;
    if (!("tool_name" in event) || event.tool_name !== "Bash") return;
    if (this.uncertain) return;
    const toolUseId = event.tool_use_id;
    if (name === "PreToolUse") {
      if (
        typeof toolUseId === "string" &&
        toolUseId &&
        !this.calls.has(toolUseId) &&
        this.calls.size < 32 &&
        isRecord(event.tool_input)
      )
        this.calls.set(toolUseId, event.tool_input);
      else {
        this.calls.clear();
        this.uncertain = true;
      }
      return;
    }
    if (name === "PostToolUse" || name === "PostToolUseFailure" || name === "PermissionDenied") {
      if (typeof toolUseId === "string") this.calls.delete(toolUseId);
      return;
    }
    if (
      name !== "PermissionRequest" ||
      toolUseId !== undefined ||
      this.calls.size !== 1 ||
      !isRecord(event.tool_input)
    )
      return;
    for (const [candidateId, input] of this.calls) {
      if (requestMatchesCall(event.tool_input, input, this.agent)) return candidateId;
    }
    return;
  }
}

// Compares a request with the only call it could belong to. A call's input is flat JSON in the
// observed CLIs, so one with nested data never matches. Codex adds fields that describe the
// approval, and new versions add more, so fields that only the request has are ignored there.
function requestMatchesCall(request: Input, call: Input, agent: ElwoodAgentKind): boolean {
  const keys = Object.keys(call);
  return (
    (agent === "codex" || Object.keys(request).length === keys.length) &&
    keys.every(
      (key) =>
        Object.hasOwn(request, key) &&
        (call[key] === null || typeof call[key] !== "object") &&
        call[key] === request[key],
    )
  );
}
