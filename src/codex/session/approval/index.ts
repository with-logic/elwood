/** Hold Codex input for native tool permission hooks (PRD §5.3). */
import { isRecord } from "../../../core/predicates.ts";
import type { PermissionAttention } from "../../../runtime/session/permission-attention.ts";
import type { SubmissionIdentity } from "../../../runtime/session/submission-ledger.ts";
import { isValidCodexRolloutPath } from "../../../state/codex-rollout.ts";
import type { CodexHookEvent, CodexHookResult } from "../../hooks/index.ts";
import { isNativeQuestionTool } from "../../questions/records.ts";
import { payloadOf } from "../../transcript/payload.ts";
import { isTurnEndPayload } from "../../transcript/rollout-boundary.ts";
import { rootTurnId } from "../../transcript/root-turn-id.ts";
import type { CodexSessionImpl } from "../instance.ts";
import type { AmbiguousPermissionRequests } from "./ambiguous.ts";
import type { EarlyPermissionHooks } from "./early-hooks.ts";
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
  private readonly earlyHooks: EarlyPermissionHooks;
  private readonly ambiguousRequests: AmbiguousPermissionRequests | undefined;
  constructor(
    attention: ApprovalAttention,
    nativeSessionId: () => string | undefined,
    resolveOwner: CodexSessionImpl["resolvePermissionOwner"],
    earlyHooks: EarlyPermissionHooks,
    ambiguousRequests?: AmbiguousPermissionRequests,
  ) {
    this.attention = attention;
    this.nativeSessionId = nativeSessionId;
    this.resolveOwner = resolveOwner;
    this.earlyHooks = earlyHooks;
    this.ambiguousRequests = ambiguousRequests;
  }

  /** Observe the validated raw hook and settle permissions with the arbitrated result.
   * Run a Stop callback only after accepting that Stop. False vetoes its native turn boundary. */
  hook(event: CodexHookEvent, inferredToolUseId?: string): HookFinalizer | undefined {
    if (event.hook_event_name === "SessionStart") return;
    if ("agent_id" in event || event.session_id !== this.nativeSessionId())
      return this.unmatchedStop(event);
    const owner = this.resolveOwner(event.turn_id);
    const path = isValidCodexRolloutPath(event.transcript_path) ? event.transcript_path : undefined;
    if (!owner) this.earlyHooks.observe(event, path, inferredToolUseId);
    if ("tool_name" in event && !isNativeQuestionTool(event.tool_name)) {
      const settle = this.ambiguousRequests?.hook(event, inferredToolUseId, owner);
      if (!owner) return settle;
    }
    if (!owner) return this.unmatchedStop(event);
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
      // A verified start identifies the turn. Only an authenticated hook can name its path.
      if (owner && owner !== this.turn?.owner) this.admit(owner, turnId, nativeSessionId);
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
    rolloutPath?: string,
  ): Turn {
    if (this.turn?.owner === owner) {
      this.turn.rolloutPath = rolloutPath ?? this.turn.rolloutPath;
      return this.turn;
    }
    // A proved successor retires the old hold without publishing status or clearing a menu.
    if (this.turn) this.attention.discard();
    this.lastRolloutEnd = undefined;
    const early = this.earlyHooks.take(nativeSessionId, turnId);
    this.turn = {
      owner,
      turnId,
      nativeSessionId,
      rolloutPath: rolloutPath ?? early?.path,
      finalizerRevision: 0,
      invocations: early?.invocations ?? new Map(),
    };
    return this.turn;
  }
}
