/** Reconcile native Codex Bash approvals with their own rollout records (PRD §5.3). */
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
function invocation(toolName: string, toolUseId: unknown): string | undefined {
  return typeof toolUseId === "string" && toolUseId
    ? JSON.stringify([toolName, toolUseId])
    : undefined;
}

type Turn = { id: string; session: string; path: string; revision: number };

export class CodexApprovals {
  private turn: Turn | undefined;
  private readonly attention: PermissionAttention;
  private readonly nativeId: () => string | undefined;
  constructor(attention: PermissionAttention, nativeId: () => string | undefined) {
    this.attention = attention;
    this.nativeId = nativeId;
  }

  hook(event: CodexHookEvent, inferredId?: string) {
    if (
      "agent_id" in event ||
      !("turn_id" in event) ||
      event.session_id !== this.nativeId() ||
      !event.turn_id ||
      !event.transcript_path
    )
      return;
    if (event.hook_event_name === "UserPromptSubmit") {
      if (this.turn?.id !== event.turn_id) {
        this.turn = {
          id: event.turn_id,
          session: event.session_id,
          path: event.transcript_path,
          revision: 0,
        };
        this.attention.end("hook", false);
      } else if (this.turn.path === event.transcript_path) {
        this.turn.revision++;
      }
      return;
    }
    const turn = this.turn;
    if (
      !turn ||
      turn.id !== event.turn_id ||
      turn.path !== event.transcript_path ||
      turn.session !== event.session_id
    )
      return;
    if (event.hook_event_name === "Stop") {
      const revision = turn.revision;
      return () => {
        if (this.turn === turn && turn.revision === revision) this.end("hook");
      };
    }
    if (!("tool_name" in event) || isNativeQuestionTool(event.tool_name.replace(/^unknown:/u, "")))
      return;
    if (event.hook_event_name === "PostToolUse") {
      this.attention.complete(
        invocation(event.tool_name, event.tool_use_id),
        "hook",
        Number.POSITIVE_INFINITY,
      );
      return;
    }
    if (event.hook_event_name !== "PermissionRequest") return;
    turn.revision++;
    const settle = this.attention.begin(
      invocation(event.tool_name, event.tool_use_id ?? inferredId),
    );
    return (result: CodexHookResult) => settle(!(result && "behavior" in result));
  }

  /** Supplied only by the verified live rollout reader before public delivery. */
  record(path: string, row: unknown) {
    const turn = this.turn;
    if (
      !(this.attention.tracksTurnEnd && turn) ||
      turn.path !== path ||
      turn.session !== this.nativeId() ||
      !isRecord(row) ||
      row["type"] !== "event_msg" ||
      typeof row["timestamp"] !== "string"
    )
      return;
    const time = Date.parse(row["timestamp"]);
    const p = row["payload"];
    if (
      !(Number.isFinite(time) && isRecord(p)) ||
      p["turn_id"] !== turn.id ||
      (p["thread_id"] !== undefined && p["thread_id"] !== turn.session)
    )
      return;
    if (isTurnEndPayload(p)) {
      if (this.attention.acceptsEndingAt(time)) this.end("transcript");
      return;
    }
    const item = p["item"];
    if (
      p["thread_id"] === turn.session &&
      p["type"] === "item_completed" &&
      isRecord(item) &&
      item["type"] === "CommandExecution" &&
      (item["status"] === "declined" ||
        item["status"] === "completed" ||
        item["status"] === "failed")
    ) {
      this.attention.complete(invocation("Bash", item["id"]), "transcript", time);
    }
  }
  private end(source: "hook" | "transcript") {
    this.turn = undefined;
    this.attention.end(
      source,
      source === "transcript",
      source === "transcript" ? "rollout_turn_ended" : undefined,
    );
  }
}

/** Bind both rendered and native permission evidence before the session can accept a prompt. */
export function bindCodexTurnObservers(session: CodexSessionImpl, observers: RenderedObservers) {
  const attention = new PermissionAttention(session, observers, codexApprovalRule);
  session.permissionAttention = attention;
  session.approvals = new CodexApprovals(attention, session.rootNativeSessionId);
  return bindTurnSubmission(session, observers);
}
