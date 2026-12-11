/** Hold Codex input for native tool permission hooks (PRD §5.3). */
import { isRecord } from "../../core/predicates.ts";
import type { RenderedObservers } from "../../core/rendered-observers.ts";
import { PermissionAttention } from "../../runtime/session/permission-attention.ts";
import { bindTurnSubmission } from "../../runtime/session/turn-submission.ts";
import { isValidCodexRolloutPath } from "../../state/codex-rollout.ts";
import type { CodexHookEvent, CodexHookResult } from "../hooks/index.ts";
import { isNativeQuestionTool } from "../questions/records.ts";
import { codexApprovalRuleId } from "../screen-table.ts";
import { payloadOf } from "../transcript/payload.ts";
import { isTurnEndPayload } from "../transcript/rollout-boundary.ts";
import { rootTurnId } from "../transcript/root-turn-id.ts";
import type { CodexSessionImpl } from "./instance.ts";

const maxInvocationFieldCodeUnits = 256;
// Tool names disambiguate reused IDs across tools. Bound both native strings before retaining them.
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
  rolloutPath: string | undefined;
  invocations: Map<string, "pre_only" | "requested_or_completed" | "ambiguous">;
  finalizerRevision: number; // Supersedes pending Stop and rollout finalizers.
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

type ApprovalAttention = Pick<
  PermissionAttention,
  "begin" | "complete" | "end" | "holdsInput" | "tracksTurnEnd" | "acceptsEndingAt"
>;
type HookFinalizer = (result: CodexHookResult) => boolean | undefined;

export class CodexApprovals {
  private turn: Turn | undefined;
  private lastRolloutEnd: Turn | undefined;
  private readonly attention: ApprovalAttention;
  private readonly nativeSessionId: () => string | undefined;
  constructor(attention: ApprovalAttention, nativeSessionId: () => string | undefined) {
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
    const path = isValidCodexRolloutPath(event.transcript_path) ? event.transcript_path : undefined;
    if (event.hook_event_name === "UserPromptSubmit") {
      this.submit(event.turn_id, event.session_id, path);
      return;
    }
    const turn = this.turn;
    if (!turn || turn.turnId !== event.turn_id || turn.nativeSessionId !== event.session_id)
      return this.unmatchedStop(event);
    turn.rolloutPath = path ?? turn.rolloutPath;
    if (event.hook_event_name === "Stop") {
      const revision = turn.finalizerRevision;
      return () => {
        if (turn.finalizerRevision !== revision) return false;
        // The scan inside this Stop may have delivered its ending. Consume that receipt once.
        if (this.turn !== turn) {
          if (this.lastRolloutEnd !== turn) return false;
          this.lastRolloutEnd = undefined;
          return true;
        }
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

  /** Read a forward verified row. Publish turn readiness after its public activities. */
  record(path: string, row: unknown): (() => void) | undefined {
    const turn = this.turn;
    if (!(turn && this.ownsRollout(turn, path))) return;
    if (!isRecord(row) || row["type"] !== "event_msg" || typeof row["timestamp"] !== "string")
      return;
    const at = Date.parse(row["timestamp"]);
    if (!Number.isFinite(at)) return;
    const payload = payloadOf(row);
    if (!payload) return;
    const ownsRootTurn = rootTurnId(payload) === turn.turnId;
    if (!ownsRootTurn) return;
    const threadId = payload["thread_id"];
    if (threadId !== undefined && threadId !== turn.nativeSessionId) return;
    if (isTurnEndPayload(payload)) {
      if (!(this.attention.tracksTurnEnd && this.attention.acceptsEndingAt(at))) return;
      const revision = turn.finalizerRevision;
      return () => {
        if (
          this.turn !== turn ||
          turn.finalizerRevision !== revision ||
          !this.ownsRollout(turn, path) ||
          !this.attention.acceptsEndingAt(at)
        )
          return;
        this.turn = undefined;
        this.lastRolloutEnd = turn;
        this.attention.end("transcript", true, "rollout_turn_ended");
      };
    }
    const item = payload["item"];
    if (threadId === undefined || payload["type"] !== "item_completed" || !isRecord(item)) return;
    if (item["type"] !== "CommandExecution") return;
    const status = item["status"];
    if (status !== "declined" && status !== "completed" && status !== "failed") return;
    const key = observeInvocation(turn, invocationKey("Bash", item["id"]), "complete");
    this.attention.complete(key, "transcript", at);
    return undefined;
  }

  private ownsRollout(turn: Turn, path: string): boolean {
    return turn.rolloutPath === path && turn.nativeSessionId === this.nativeSessionId();
  }

  private unmatchedStop(event: CodexHookEvent): HookFinalizer | undefined {
    // Preserve ordinary Stop behavior when there is no permission owned by a live request.
    return event.hook_event_name === "Stop" ? () => !this.attention.holdsInput : undefined;
  }

  private submit(turnId: string, nativeSessionId: string, rolloutPath: string | undefined): void {
    if (this.turn?.turnId === turnId && this.turn.nativeSessionId === nativeSessionId) {
      this.turn.finalizerRevision++;
      this.turn.rolloutPath = rolloutPath ?? this.turn.rolloutPath;
      return;
    }
    this.lastRolloutEnd = undefined;
    this.turn = {
      turnId,
      nativeSessionId,
      rolloutPath,
      finalizerRevision: 0,
      invocations: new Map(),
    };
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
