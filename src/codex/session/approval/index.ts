/** Hold Codex input for native tool permission hooks (PRD §5.3). */
import { isRecord } from "../../../core/predicates.ts";
import type { RenderedObservers } from "../../../core/rendered-observers.ts";
import { PermissionAttention } from "../../../runtime/session/permission-attention.ts";
import type { SubmissionIdentity } from "../../../runtime/session/submission-ledger.ts";
import { bindTurnSubmission } from "../../../runtime/session/turn-submission.ts";
import { isValidCodexRolloutPath } from "../../../state/codex-rollout.ts";
import type { CodexHookEvent, CodexHookResult } from "../../hooks/index.ts";
import { isNativeQuestionTool } from "../../questions/records.ts";
import { codexApprovalRuleId } from "../../screen-table.ts";
import { payloadOf } from "../../transcript/payload.ts";
import { isTurnEndPayload } from "../../transcript/rollout-boundary.ts";
import { rootTurnId } from "../../transcript/root-turn-id.ts";
import type { CodexSessionImpl } from "../instance.ts";
import {
  invocationKey,
  observeInvocation,
  type PermissionInvocations,
  rolloutCommandKey,
} from "./invocations.ts";

type Turn = {
  owner: SubmissionIdentity;
  turnId: string;
  nativeSessionId: string;
  rolloutPath: string | undefined;
  invocations: PermissionInvocations;
  finalizerRevision: number; // Supersedes pending Stop and rollout finalizers.
};

type ApprovalAttention = Pick<
  PermissionAttention,
  "begin" | "complete" | "discard" | "end" | "holdsInput" | "tracksTurnEnd" | "acceptsEndingAt"
>;
type HookFinalizer = (result: CodexHookResult) => boolean | undefined;

export class CodexApprovals {
  private turn: Turn | undefined;
  private lastRolloutEnd: Turn | undefined;
  private readonly attention: ApprovalAttention;
  private readonly nativeSessionId: () => string | undefined;
  private readonly resolveOwner: CodexSessionImpl["resolvePermissionOwner"];
  constructor(
    attention: ApprovalAttention,
    nativeSessionId: () => string | undefined,
    resolveOwner: CodexSessionImpl["resolvePermissionOwner"],
  ) {
    this.attention = attention;
    this.nativeSessionId = nativeSessionId;
    this.resolveOwner = resolveOwner;
  }

  /** Observe the validated raw hook and settle permissions with the arbitrated result.
   * Run a Stop callback only after accepting that Stop. False vetoes its native turn boundary. */
  hook(event: CodexHookEvent, inferredToolUseId?: string): HookFinalizer | undefined {
    const isCurrentMainTurnEvent =
      !("agent_id" in event) && "turn_id" in event && event.session_id === this.nativeSessionId();
    if (!isCurrentMainTurnEvent) return this.unmatchedStop(event);
    const owner = this.resolveOwner(event.turn_id);
    if (!owner) return this.unmatchedStop(event);
    const path = isValidCodexRolloutPath(event.transcript_path) ? event.transcript_path : undefined;
    const turn = this.admit(owner, event.turn_id, event.session_id, path);
    if (event.hook_event_name === "UserPromptSubmit") {
      turn.finalizerRevision++;
      return;
    }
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
        if (!this.isLive(turn)) return false;
        this.turn = undefined;
        this.attention.end("hook", false);
        return true;
      };
    }
    if (!("tool_name" in event) || isNativeQuestionTool(event.tool_name)) return;
    const key = invocationKey(event.tool_name, event.tool_use_id ?? inferredToolUseId);
    if (event.hook_event_name === "PreToolUse") observeInvocation(turn.invocations, key, "pre");
    if (event.hook_event_name === "PostToolUse")
      this.attention.complete(
        observeInvocation(turn.invocations, key, "complete"),
        "hook",
        Date.now(),
      );
    if (event.hook_event_name !== "PermissionRequest") return;
    turn.finalizerRevision++;
    // This hold starts before execution. A fresh interrupt may retire it during arbitration.
    const settle = this.attention.begin(observeInvocation(turn.invocations, key, "request"), {
      preTool: true,
      ownsInvocation: () => this.isLive(turn),
    });
    return (result): undefined => {
      const requiresHumanDecision = !(result && "behavior" in result);
      settle(requiresHumanDecision);
    };
  }
  /** Read a forward verified row. Publish turn readiness after its public activities. */
  record(path: string, row: unknown): (() => void) | undefined {
    if (!isRecord(row) || row["type"] !== "event_msg") return;
    const payload = payloadOf(row);
    const nativeSessionId = this.nativeSessionId();
    if (!payload || nativeSessionId === undefined) return;
    const turnId = rootTurnId(payload);
    const threadId = payload["thread_id"];
    if (!turnId || (threadId !== undefined && threadId !== nativeSessionId)) return;
    if (payload["type"] === "task_started") {
      const owner = this.resolveOwner(turnId);
      if (owner && owner !== this.turn?.owner) this.admit(owner, turnId, nativeSessionId, path);
      return;
    }
    const turn = this.turn;
    if (!turn || turn.turnId !== turnId || turn.rolloutPath !== path || !this.isLive(turn)) return;
    if (typeof row["timestamp"] !== "string") return;
    const at = Date.parse(row["timestamp"]);
    if (!Number.isFinite(at)) return;
    if (isTurnEndPayload(payload)) return this.captureRolloutEnd(turn, path, at);
    const key = threadId === undefined ? undefined : rolloutCommandKey(payload);
    if (key)
      this.attention.complete(
        observeInvocation(turn.invocations, key, "complete"),
        "transcript",
        at,
      );
    return undefined;
  }
  private captureRolloutEnd(turn: Turn, path: string, at: number): (() => void) | undefined {
    if (!(this.attention.tracksTurnEnd && this.attention.acceptsEndingAt(at))) return;
    const revision = turn.finalizerRevision;
    return () => {
      if (
        turn.finalizerRevision !== revision ||
        turn.rolloutPath !== path ||
        !this.isLive(turn) ||
        !this.attention.acceptsEndingAt(at)
      )
        return;
      this.turn = undefined;
      this.lastRolloutEnd = turn;
      this.attention.end("transcript", true, "rollout_turn_ended");
    };
  }

  private isLive(turn: Turn): boolean {
    return (
      this.turn === turn &&
      turn.nativeSessionId === this.nativeSessionId() &&
      this.resolveOwner(turn.turnId) === turn.owner
    );
  }

  private unmatchedStop(event: CodexHookEvent): HookFinalizer | undefined {
    // Preserve ordinary Stop behavior when there is no permission owned by a live request.
    return event.hook_event_name === "Stop" ? () => !this.attention.holdsInput : undefined;
  }

  private admit(
    owner: SubmissionIdentity,
    turnId: string,
    nativeSessionId: string,
    rolloutPath: string | undefined,
  ): Turn {
    if (this.turn?.owner === owner) {
      this.turn.rolloutPath = rolloutPath ?? this.turn.rolloutPath;
      return this.turn;
    }
    // A proved successor retires the old hold without publishing status or clearing a menu.
    if (this.turn) this.attention.discard();
    this.lastRolloutEnd = undefined;
    this.turn = {
      owner,
      turnId,
      nativeSessionId,
      rolloutPath,
      finalizerRevision: 0,
      invocations: new Map(),
    };
    return this.turn;
  }
}

export function bindCodexTurnObservers(
  session: CodexSessionImpl,
  observers: RenderedObservers<"codex">,
) {
  const attention = new PermissionAttention(session, observers, codexApprovalRuleId);
  session.permissionAttention = attention;
  session.approvals = new CodexApprovals(
    attention,
    session.rootNativeSessionId,
    session.resolvePermissionOwner,
  );
  return bindTurnSubmission(session, observers);
}
