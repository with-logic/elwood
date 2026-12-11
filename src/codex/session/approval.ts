/** Hold Codex input for native tool permission hooks (PRD §5.3). */
import type { RenderedObservers } from "../../core/rendered-observers.ts";
import { PermissionAttention } from "../../runtime/session/permission-attention.ts";
import { bindTurnSubmission } from "../../runtime/session/turn-submission.ts";
import type { CodexHookEvent, CodexHookResult } from "../hooks/index.ts";
import { isNativeQuestionTool } from "../questions/records.ts";
import { codexApprovalRuleId } from "../screen-table.ts";
import type { CodexSessionImpl } from "./instance.ts";

// The native bridge permits arbitrary strings. Bound each identity before storing it.
const maxInvocationFieldCodeUnits = 256;

// A completion cannot discharge a different tool with the same opaque native ID.
function invocationKey(toolName: string, toolUseId: unknown): string | undefined {
  if (typeof toolUseId !== "string" || !toolUseId) return;
  if (
    toolUseId.length > maxInvocationFieldCodeUnits ||
    toolName.length > maxInvocationFieldCodeUnits
  )
    return;
  return JSON.stringify([toolName, toolUseId]);
}

type Turn = {
  turnId: string;
  nativeSessionId: string;
  invocations: Map<string, "pre_only" | "requested_or_completed" | "ambiguous">;
  /** Same-turn submissions and new approvals invalidate pending Stop finalizers. */
  finalizerRevision: number;
};

const maxInvocationHistory = 256;

// Completion has no generation on the wire. Once a key is reused, only a turn ending
// can retire its newer approval. New keys beyond the history limit use the same fallback.
function observeInvocation(
  turn: Turn,
  key: string | undefined,
  phase: "pre" | "request" | "complete",
) {
  if (!key) return;
  const previous = turn.invocations.get(key);
  if (previous === "ambiguous" || (!previous && turn.invocations.size >= maxInvocationHistory))
    return;
  // PreToolUse can lead into a request. A second start, or a request after
  // a request/completion, gives this key more than one possible owner.
  const repeatedStart = phase === "pre" && previous !== undefined;
  const repeatedRequest = phase === "request" && previous === "requested_or_completed";
  if (repeatedStart || repeatedRequest) {
    turn.invocations.set(key, "ambiguous");
    return;
  }
  turn.invocations.set(key, phase === "pre" ? "pre_only" : "requested_or_completed");
  return key;
}

type HookAttention = Pick<PermissionAttention, "begin" | "complete" | "end" | "holdsInput">;

type HookFinalizer = (result: CodexHookResult) => boolean | undefined;

export class CodexApprovals {
  private turn: Turn | undefined;
  private readonly attention: HookAttention;
  private readonly nativeSessionId: () => string | undefined;
  constructor(attention: HookAttention, nativeSessionId: () => string | undefined) {
    this.attention = attention;
    this.nativeSessionId = nativeSessionId;
  }

  /** Observe the validated raw hook and settle permissions with the arbitrated result.
   * Run a Stop callback only after accepting that Stop. False vetoes its native turn boundary. */
  hook(event: CodexHookEvent, inferredToolUseId?: string): HookFinalizer | undefined {
    const validMainTurn =
      !("agent_id" in event) &&
      "turn_id" in event &&
      event.session_id === this.nativeSessionId() &&
      event.turn_id !== "";
    if (!validMainTurn) return this.unmatchedStop(event);
    if (event.hook_event_name === "UserPromptSubmit") {
      this.submit(event.turn_id, event.session_id);
      return;
    }
    const turn = this.turn;
    if (!turn || turn.turnId !== event.turn_id || turn.nativeSessionId !== event.session_id)
      return this.unmatchedStop(event);
    if (event.hook_event_name === "Stop") {
      const revision = turn.finalizerRevision;
      return () => {
        if (this.turn !== turn || turn.finalizerRevision !== revision) return false;
        this.turn = undefined;
        this.attention.end("hook", false);
        return true;
      };
    }
    if (!("tool_name" in event) || isNativeQuestionTool(event.tool_name)) return;
    const key = invocationKey(event.tool_name, event.tool_use_id ?? inferredToolUseId);
    if (event.hook_event_name === "PreToolUse") observeInvocation(turn, key, "pre");
    if (event.hook_event_name === "PostToolUse")
      this.attention.complete(observeInvocation(turn, key, "complete"), "hook", Date.now());
    if (event.hook_event_name !== "PermissionRequest") return;
    turn.finalizerRevision++;
    // This hold starts before execution. A fresh interrupt may retire it during arbitration.
    const settle = this.attention.begin(observeInvocation(turn, key, "request"), { preTool: true });
    return (result): undefined => {
      const requiresHumanDecision = !(result && "behavior" in result);
      settle(requiresHumanDecision);
    };
  }

  private unmatchedStop(event: CodexHookEvent): HookFinalizer | undefined {
    // Preserve ordinary Stop behavior when there is no permission owned by a live request.
    return event.hook_event_name === "Stop" ? () => !this.attention.holdsInput : undefined;
  }

  private submit(turnId: string, nativeSessionId: string): void {
    if (this.turn?.turnId === turnId && this.turn.nativeSessionId === nativeSessionId) {
      this.turn.finalizerRevision++;
      return;
    }
    this.turn = { turnId, nativeSessionId, finalizerRevision: 0, invocations: new Map() };
    this.attention.end("hook", false);
  }
}

/** Bind rendered and hook permission evidence before the session can accept a prompt. */
export function bindCodexTurnObservers(
  session: CodexSessionImpl,
  observers: RenderedObservers<"codex">,
) {
  const attention = new PermissionAttention(session, observers, codexApprovalRuleId);
  session.permissionAttention = attention;
  session.approvals = new CodexApprovals(attention, session.rootNativeSessionId);
  return bindTurnSubmission(session, observers);
}
