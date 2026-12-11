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
  /** Same-turn submissions and new approvals invalidate pending Stop and rollout finalizers. */
  finalizerRevision: number;
};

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
    if (event.hook_event_name === "PostToolUse") {
      this.attention.complete(
        invocationKey(event.tool_name, event.tool_use_id),
        "hook",
        Number.POSITIVE_INFINITY,
      );
      return;
    }
    if (event.hook_event_name !== "PermissionRequest") return;
    turn.finalizerRevision++;
    const settle = this.attention.begin(
      invocationKey(event.tool_name, event.tool_use_id ?? inferredToolUseId),
    );
    return (result): undefined => {
      settle(!(result && "behavior" in result));
    };
  }

  /** Verified live records may finish the turn only after the row's public activities. */
  record(
    transcriptPath: string,
    row: unknown,
    afterDelivery: (finish: () => void) => void = (finish) => finish(),
  ) {
    const turn = this.turn;
    if (!(turn && this.attention.tracksTurnEnd)) return;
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
    if (
      !(Number.isFinite(evidenceTimeMs) && isRecord(payload)) ||
      payload["turn_id"] !== turn.turnId ||
      (payload["thread_id"] !== undefined && payload["thread_id"] !== turn.nativeSessionId)
    )
      return;
    if (isTurnEndPayload(payload)) {
      if (!this.attention.acceptsEndingAt(evidenceTimeMs)) return;
      const revision = turn.finalizerRevision;
      afterDelivery(() => {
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
      });
      return;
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
      this.attention.complete(invocationKey("Bash", item["id"]), "transcript", evidenceTimeMs);
    }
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
