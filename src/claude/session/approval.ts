/** Observe a Claude permission from its pre-tool hook through native completion (PRD §5.3). */
import type { HookObservation } from "../../core/hook-observation.ts";
import { isRecord } from "../../core/predicates.ts";
import type { RenderedObservers } from "../../core/rendered-observers.ts";
import { PermissionAttention } from "../../runtime/session/permission-attention.ts";
import { bindTurnSubmission } from "../../runtime/session/turn-submission.ts";
import { isBlock } from "../hooks/dispatch.ts";
import type { ClaudeHookEvent, ClaudeHookResult } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import { claudePermissionRuleId } from "../screen-table.ts";
import type { ClaudeSessionImpl } from "./instance.ts";
import { ClaudePermissionTools, preToolHold } from "./permission-tools.ts";

type TurnIdentity = { turnId: string; nativeSessionId: string; transcriptPath: string };
type Turn = TurnIdentity & { revision: number; tools: ClaudePermissionTools };
type PermissionSettlement = ((result: ClaudeHookResult) => void) | (() => boolean);
type ApprovalAttention = Pick<PermissionAttention, "begin" | "complete" | "end">;

function matchesTurn(
  turn: TurnIdentity,
  turnId: string,
  nativeSessionId: string,
  transcriptPath: string,
) {
  return (
    turn.turnId === turnId &&
    turn.nativeSessionId === nativeSessionId &&
    turn.transcriptPath === transcriptPath
  );
}

export class ClaudeApprovals {
  private turn: Turn | undefined;
  private submitGeneration = 0;
  private ended: TurnIdentity | undefined;
  private readonly attention: ApprovalAttention;
  private readonly currentNativeSessionId: () => string | undefined;
  constructor(attention: ApprovalAttention, currentNativeSessionId: () => string | undefined) {
    this.attention = attention;
    this.currentNativeSessionId = currentNativeSessionId;
  }

  /** Capture hook ownership before notifying listeners. Settle after caller arbitration. */
  hook(
    event: ClaudeHookEvent,
    inferredToolUseId?: string,
    matched?: (toolUseId: string) => void,
  ): PermissionSettlement | undefined {
    if ("agent_id" in event || !event.transcript_path) return;
    const {
      session_id: nativeSessionId,
      transcript_path: transcriptPath,
      hook_event_name: name,
    } = event;
    const turnId = claudePromptId(event["prompt_id"]);
    if (!turnId) return;
    if (name === "UserPromptSubmit") {
      const generation = ++this.submitGeneration;
      return (result) => {
        if (
          generation === this.submitGeneration &&
          !isBlock(result) &&
          nativeSessionId === this.currentNativeSessionId()
        )
          this.start(turnId, nativeSessionId, transcriptPath);
      };
    }
    if (nativeSessionId !== this.currentNativeSessionId()) return;
    const begins =
      (name === "PreToolUse" && preToolHold(event.tool_name)) ||
      (name === "PermissionRequest" &&
        typeof event.tool_name === "string" &&
        event.tool_name !== "AskUserQuestion");
    // Code Mode can invoke a tool in a self-started turn before any new UserPromptSubmit.
    if (
      !this.turn &&
      begins &&
      this.ended?.nativeSessionId === nativeSessionId &&
      this.ended.transcriptPath === transcriptPath &&
      this.ended.turnId !== turnId
    )
      this.start(turnId, nativeSessionId, transcriptPath);
    const turn = this.turn;
    if (!(turn && matchesTurn(turn, turnId, nativeSessionId, transcriptPath))) return;
    if (name === "Stop" || name === "StopFailure") {
      const revision = turn.revision;
      return () => {
        if (this.turn === turn && turn.revision === revision) {
          this.turn = undefined;
          this.ended = { turnId, nativeSessionId, transcriptPath };
          this.attention.end("hook", name === "StopFailure");
          return true;
        }
        return false;
      };
    }
    if (begins) turn.revision++;
    return turn.tools.observe(event, inferredToolUseId, matched);
  }

  private start(turnId: string, nativeSessionId: string, transcriptPath: string) {
    if (this.turn && matchesTurn(this.turn, turnId, nativeSessionId, transcriptPath)) return;
    this.turn = {
      turnId,
      nativeSessionId,
      transcriptPath,
      revision: 0,
      tools: new ClaudePermissionTools(this.attention),
    };
    this.attention.end("hook", false);
  }

  /** The transcript reader supplies complete, forward-only records from the main conversation. */
  record(row: unknown, turnId: string | undefined): void {
    const turn = this.turn;
    if (!turn || turn.turnId !== turnId || turn.nativeSessionId !== this.currentNativeSessionId())
      return;
    if (
      !isRecord(row) ||
      row["type"] !== "user" ||
      row["isSidechain"] !== false ||
      row["sessionId"] !== turn.nativeSessionId ||
      row["promptId"] !== turn.turnId ||
      typeof row["timestamp"] !== "string"
    )
      return;
    const evidenceTimeMs = Date.parse(row["timestamp"]);
    const message = row["message"];
    if (
      !(Number.isFinite(evidenceTimeMs) && isRecord(message)) ||
      message["role"] !== "user" ||
      !Array.isArray(message["content"])
    )
      return;
    for (const block of message["content"])
      if (isRecord(block) && block["type"] === "tool_result")
        turn.tools.complete(claudePromptId(block["tool_use_id"]), "transcript", evidenceTimeMs);
  }
}

export function bindClaudeTurnObservers(
  session: ClaudeSessionImpl,
  observers: RenderedObservers<"claude">,
) {
  const attention = new PermissionAttention(session, observers, claudePermissionRuleId);
  session.permissionAttention = attention;
  session.approvals = new ClaudeApprovals(attention, session.nativeSessionId);
  return bindTurnSubmission(session, observers);
}

/** Prepare the hook result callback. Accepted Stop callers use its boolean to decide
 * whether it may publish readiness. Unmatched Stops preserve an active permission hold. */
export function captureClaudePermission(
  session: ClaudeSessionImpl | undefined,
  event: ClaudeHookEvent,
  inferredToolUseId: string | undefined,
  observation: HookObservation,
) {
  const ending =
    event.hook_event_name === "Stop" || event.hook_event_name === "StopFailure"
      ? session?.stopCompletion?.captureSubmissionGeneration()
      : undefined;
  let toolUseId = inferredToolUseId;
  let settle: PermissionSettlement | undefined;
  observation.run("lifecycle", () => {
    settle = session?.approvals?.hook(event, inferredToolUseId, (match) => {
      toolUseId = match;
    });
  });
  function permission(result: ClaudeHookResult, acceptedStop = false) {
    if ((event.hook_event_name === "Stop") !== acceptedStop || ending?.() === false) return;
    // An untagged or foreign Stop can end an ordinary turn, but cannot release a permission.
    const held = acceptedStop && session?.permissionAttention?.holdsInput === true;
    const outcome = { accepted: !held };
    observation.run("lifecycle", () => {
      if (settle) outcome.accepted = settle(result) !== false;
    });
    return outcome.accepted;
  }
  return { settle: permission, toolUseId };
}
