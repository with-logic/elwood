/** Observe a Claude permission from its pre-tool hook through native completion (PRD §5.3). */
import type { HookObservation } from "../../core/hook-observation.ts";
import { isRecord } from "../../core/predicates.ts";
import type { RenderedObservers } from "../../core/rendered-observers.ts";
import { PermissionAttention } from "../../runtime/session/permission-attention.ts";
import { bindTurnSubmission } from "../../runtime/session/turn-submission.ts";
import { isBlock } from "../hooks/dispatch.ts";
import type { ClaudeHookEvent, ClaudeHookResult } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import { claudePermissionRule } from "../screen-table.ts";
import type { ClaudeSessionImpl } from "./instance.ts";
import { ClaudePermissionTools, preToolHold } from "./permission-tools.ts";

type Turn = {
  id: string;
  session: string;
  path: string;
  revision: number;
  tools: ClaudePermissionTools;
};
type Outcome = ((result: ClaudeHookResult) => void) | (() => boolean);

export class ClaudeApprovals {
  private turn: Turn | undefined;
  private submitGeneration = 0;
  private ended: { session: string; path: string; id: string } | undefined;
  private readonly attention: PermissionAttention;
  private readonly nativeId: () => string | undefined;
  constructor(attention: PermissionAttention, nativeId: () => string | undefined) {
    this.attention = attention;
    this.nativeId = nativeId;
  }

  hook(
    event: ClaudeHookEvent,
    inferredId?: string,
    matched?: (id: string) => void,
  ): Outcome | undefined {
    if ("agent_id" in event || !event.transcript_path) return;
    const { session_id: session, transcript_path: path, hook_event_name: name } = event;
    const id = claudePromptId(event["prompt_id"]);
    if (!id) return;
    if (name === "UserPromptSubmit") {
      const generation = ++this.submitGeneration;
      return (result) => {
        if (generation === this.submitGeneration && !isBlock(result) && session === this.nativeId())
          this.start(id, session, path);
      };
    }
    if (session !== this.nativeId()) return;
    const begins =
      (name === "PreToolUse" && preToolHold(event.tool_name)) ||
      (name === "PermissionRequest" &&
        typeof event.tool_name === "string" &&
        event.tool_name !== "AskUserQuestion");
    // Code Mode can invoke a tool in a self-started turn before any new UserPromptSubmit.
    if (
      !this.turn &&
      begins &&
      this.ended?.session === session &&
      this.ended.path === path &&
      this.ended.id !== id
    )
      this.start(id, session, path);
    const turn = this.turn;
    if (!turn || turn.id !== id || turn.session !== session || turn.path !== path) return;
    if (name === "Stop" || name === "StopFailure") {
      const revision = turn.revision;
      return () => {
        if (this.turn === turn && turn.revision === revision) {
          this.turn = undefined;
          this.ended = { id: turn.id, path: turn.path, session: turn.session };
          this.attention.end("hook", name === "StopFailure");
          return true;
        }
        return false;
      };
    }
    if (begins) turn.revision++;
    return turn.tools.observe(event, inferredId, matched);
  }

  private start(id: string, session: string, path: string) {
    if (this.turn?.id === id && this.turn.path === path && this.turn.session === session) return;
    this.turn = {
      id,
      session,
      path,
      revision: 0,
      tools: new ClaudePermissionTools(this.attention),
    };
    this.attention.end("hook", false);
  }

  /** The transcript reader supplies complete, forward-only records from the main conversation. */
  record(row: unknown, turnId: string | undefined): void {
    const turn = this.turn;
    if (
      !turn ||
      turn.id !== turnId ||
      turn.session !== this.nativeId() ||
      !isRecord(row) ||
      row["type"] !== "user" ||
      row["isSidechain"] !== false ||
      row["sessionId"] !== turn.session ||
      row["promptId"] !== turn.id ||
      typeof row["timestamp"] !== "string"
    )
      return;
    const time = Date.parse(row["timestamp"]);
    const message = row["message"];
    if (
      !(Number.isFinite(time) && isRecord(message)) ||
      message["role"] !== "user" ||
      !Array.isArray(message["content"])
    )
      return;
    for (const block of message["content"])
      if (isRecord(block) && block["type"] === "tool_result")
        turn.tools.complete(claudePromptId(block["tool_use_id"]), "transcript", time);
  }
}

export function bindClaudeTurnObservers(
  session: ClaudeSessionImpl,
  observers: RenderedObservers<"claude">,
) {
  const attention = new PermissionAttention(session, observers, claudePermissionRule);
  session.permissionAttention = attention;
  session.approvals = new ClaudeApprovals(attention, session.nativeSessionId);
  return bindTurnSubmission(session, observers);
}

export function captureClaudePermission(
  session: ClaudeSessionImpl | undefined,
  event: ClaudeHookEvent,
  id: string | undefined,
  observation: HookObservation,
) {
  const ending =
    event.hook_event_name === "Stop" || event.hook_event_name === "StopFailure"
      ? session?.stopCompletion?.captureSubmissionGeneration()
      : undefined;
  let permissionId = id;
  let settle: Outcome | undefined;
  observation.run("lifecycle", () => {
    settle = session?.approvals?.hook(event, id, (match) => {
      permissionId = match;
    });
  });
  function permission(result: ClaudeHookResult, acceptedStop = false) {
    if ((event.hook_event_name === "Stop") !== acceptedStop || ending?.() === false) return;
    const outcome = { accepted: true };
    observation.run("lifecycle", () => {
      outcome.accepted = settle?.(result) !== false;
    });
    return outcome.accepted;
  }
  return { settle: permission, permissionId };
}
