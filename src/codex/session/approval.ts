/** Reconcile main-session Codex tool approvals with native hooks and verified rollout records (PRD §5.3). */
import { isRecord } from "../../core/predicates.ts";
import type { RenderedObservers } from "../../core/rendered-observers.ts";
import { PermissionAttention } from "../../runtime/session/permission-attention.ts";
import { bindTurnSubmission } from "../../runtime/session/turn-submission.ts";
import type { CodexHookEvent, CodexHookResult } from "../hooks/index.ts";
import { isNativeQuestionTool } from "../questions/records.ts";
import { codexApprovalRule } from "../screen-table.ts";
import { isTurnEndPayload } from "../transcript/turn-end.ts";
import type { CodexSessionImpl } from "./instance.ts";

// A command record must never discharge a different tool with the same opaque native ID.
function invocationKey(toolName: string, toolUseId: unknown): string | undefined {
  return typeof toolUseId === "string" && toolUseId
    ? JSON.stringify([toolName, toolUseId])
    : undefined;
}

type Turn = {
  turnId: string;
  nativeSessionId: string;
  transcriptPath: string;
  invocations: Map<string, "pre" | "used" | "ambiguous">;
  /** Same-turn submissions and new approvals invalidate pending Stop and rollout finalizers. */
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
  if ((phase === "pre" && previous) || (phase === "request" && previous === "used")) {
    turn.invocations.set(key, "ambiguous");
    return;
  }
  turn.invocations.set(key, phase === "pre" ? "pre" : "used");
  return key;
}

type HookFinalizer = (result: CodexHookResult) => boolean | undefined;

export class CodexApprovals {
  private turn: Turn | undefined;
  private lastRolloutEnd: Turn | undefined;
  private readonly attention: PermissionAttention;
  private readonly nativeSessionId: () => string | undefined;
  constructor(attention: PermissionAttention, nativeSessionId: () => string | undefined) {
    this.attention = attention;
    this.nativeSessionId = nativeSessionId;
  }

  /** Settle a permission callback with the arbitrated result. Run a Stop callback only
   * after the adapter accepts that Stop. A false result vetoes its native turn boundary. */
  hook(event: CodexHookEvent, inferredToolUseId?: string): HookFinalizer | undefined {
    if (
      "agent_id" in event ||
      !("turn_id" in event) ||
      event.session_id !== this.nativeSessionId() ||
      !event.turn_id ||
      !event.transcript_path
    )
      return;
    if (event.hook_event_name === "UserPromptSubmit") {
      if (this.turn?.turnId !== event.turn_id) {
        this.lastRolloutEnd = undefined;
        this.turn = {
          turnId: event.turn_id,
          nativeSessionId: event.session_id,
          transcriptPath: event.transcript_path,
          finalizerRevision: 0,
          invocations: new Map(),
        };
        this.attention.end("hook", false);
      } else if (this.turn.transcriptPath === event.transcript_path) {
        this.turn.finalizerRevision++;
      }
      return;
    }
    const turn = this.turn;
    if (
      !turn ||
      turn.turnId !== event.turn_id ||
      turn.transcriptPath !== event.transcript_path ||
      turn.nativeSessionId !== event.session_id
    )
      return;
    if (event.hook_event_name === "Stop") {
      const revision = turn.finalizerRevision;
      return () => {
        if (turn.finalizerRevision !== revision) return false;
        if (this.turn !== turn) return this.lastRolloutEnd === turn;
        this.turn = undefined;
        this.attention.end("hook", false);
        return true;
      };
    }
    if (!("tool_name" in event) || isNativeQuestionTool(event.tool_name.replace(/^unknown:/u, "")))
      return;
    const key = invocationKey(event.tool_name, event.tool_use_id ?? inferredToolUseId);
    if (event.hook_event_name === "PreToolUse") observeInvocation(turn, key, "pre");
    if (event.hook_event_name === "PostToolUse")
      this.attention.complete(observeInvocation(turn, key, "complete"), "hook", Date.now());
    if (event.hook_event_name !== "PermissionRequest") return;
    turn.finalizerRevision++;
    const settle = this.attention.begin(observeInvocation(turn, key, "request"));
    return (result): undefined => {
      const requiresHumanDecision = !(result && "behavior" in result);
      settle(requiresHumanDecision);
    };
  }

  /** Return an owning turn's finalizer for delivery after the row's public activities. */
  record(transcriptPath: string, row: unknown) {
    const turn = this.turn;
    if (!turn) return;
    const ownsRollout =
      turn.transcriptPath === transcriptPath && turn.nativeSessionId === this.nativeSessionId();
    if (
      !(ownsRollout && isRecord(row)) ||
      row["type"] !== "event_msg" ||
      typeof row["timestamp"] !== "string"
    )
      return;
    const evidenceTimeMs = Date.parse(row["timestamp"]);
    const payload = row["payload"];
    if (!(Number.isFinite(evidenceTimeMs) && isRecord(payload))) return;
    // Some native turn-end records omit thread_id. The verified rollout already owns the thread.
    const matchesCurrentTurnPayload =
      payload["turn_id"] === turn.turnId &&
      (payload["thread_id"] === undefined || payload["thread_id"] === turn.nativeSessionId);
    if (!matchesCurrentTurnPayload) return;
    if (isTurnEndPayload(payload)) {
      if (!(this.attention.tracksTurnEnd && this.attention.acceptsEndingAt(evidenceTimeMs))) return;
      const revision = turn.finalizerRevision;
      return () => {
        if (
          this.turn !== turn ||
          turn.finalizerRevision !== revision ||
          turn.nativeSessionId !== this.nativeSessionId() ||
          !this.attention.acceptsEndingAt(evidenceTimeMs)
        )
          return;
        this.turn = undefined;
        this.lastRolloutEnd = turn;
        this.attention.end("transcript", true, "rollout_turn_ended");
      };
    }
    // Only Bash has a matching CommandExecution completion in the native rollout.
    const item = payload["item"];
    if (
      payload["thread_id"] === turn.nativeSessionId &&
      payload["type"] === "item_completed" &&
      isRecord(item) &&
      item["type"] === "CommandExecution" &&
      (item["status"] === "declined" ||
        item["status"] === "completed" ||
        item["status"] === "failed")
    ) {
      const key = observeInvocation(turn, invocationKey("Bash", item["id"]), "complete");
      this.attention.complete(key, "transcript", evidenceTimeMs);
    }
    return;
  }
}

/** Bind both rendered and native permission evidence before the session can accept a prompt. */
export function bindCodexTurnObservers(
  session: CodexSessionImpl,
  observers: RenderedObservers<"codex">,
) {
  const attention = new PermissionAttention(session, observers, codexApprovalRule);
  session.permissionAttention = attention;
  session.approvals = new CodexApprovals(attention, session.rootNativeSessionId);
  return bindTurnSubmission(session, observers);
}
