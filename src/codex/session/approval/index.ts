/** Hold Codex input for native tool permission hooks (PRD §5.3). */
import type { SubmissionIdentity } from "../../../runtime/session/submission-ledger.ts";
import { isValidCodexRolloutPath } from "../../../state/codex-rollout.ts";
import { isTurnEndPayload } from "../../transcript/rollout-boundary.ts";
import type { CodexSessionImpl } from "../instance.ts";
import type { AmbiguousPermissionRequests } from "./ambiguous.ts";
import {
  observeInvocation,
  permissionTool,
  type RawApprovalHook,
  rolloutCommandKey,
} from "./invocations.ts";
import { permissionRecord } from "./rollout.ts";
import {
  type ApprovalAttention,
  type HookFinalizer,
  permissionStopReason,
  type Turn,
} from "./types.ts";

type EarlyRequests = Pick<
  AmbiguousPermissionRequests,
  "hook" | "holdsInput" | "discardHoldsIfAllMatchStop" | "observeHookPath" | "captureEnding"
>;

export class CodexApprovals {
  private turn: Turn | undefined;
  private lastRolloutEnd: Turn | undefined;
  private readonly attention: ApprovalAttention;
  private readonly nativeSessionId: () => string | undefined;
  private readonly resolveOwner: CodexSessionImpl["resolvePermissionOwner"];
  private readonly ambiguousRequests: EarlyRequests | undefined;
  constructor(
    attention: ApprovalAttention,
    nativeSessionId: () => string | undefined,
    resolveOwner: CodexSessionImpl["resolvePermissionOwner"],
    ambiguousRequests?: EarlyRequests,
  ) {
    this.attention = attention;
    this.nativeSessionId = nativeSessionId;
    this.resolveOwner = resolveOwner;
    this.ambiguousRequests = ambiguousRequests;
  }

  /** Observe the validated raw hook and settle permissions with the arbitrated result.
   * Run a Stop callback only after accepting that Stop. A false result vetoes its native
   * turn boundary silently. A reason vetoes it and is recorded in status decisions. */
  hook(event: RawApprovalHook, inferredToolUseId?: string): HookFinalizer | undefined {
    const isCurrentMainTurnEvent =
      !("agent_id" in event) && "turn_id" in event && event.session_id === this.nativeSessionId();
    if (!isCurrentMainTurnEvent) return this.unmatchedStop(event);
    const owner = this.resolveOwner(event.turn_id);
    const tool = permissionTool(event, inferredToolUseId);
    const settleEarly = tool && this.ambiguousRequests?.hook(tool, owner, event.session_id);
    const path = isValidCodexRolloutPath(event.transcript_path) ? event.transcript_path : undefined;
    const earlyPath = this.ambiguousRequests?.observeHookPath(
      event.turn_id,
      event.session_id,
      owner,
      path,
    );
    if (!owner) return settleEarly ?? this.unmatchedStop(event);
    const turn = this.admit(owner, event.turn_id, event.session_id, path ?? earlyPath);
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
          // A verified ending can retire the published request yet leave
          // the same native turn live behind an earlier, unidentified one.
          if (this.ownsNativeTurn(turn)) this.ambiguousRequests?.discardHoldsIfAllMatchStop(turn);
          return true;
        }
        if (!this.isLive(turn)) return false;
        this.ambiguousRequests?.discardHoldsIfAllMatchStop(turn);
        this.turn = undefined;
        this.attention.end("hook", false);
        return true;
      };
    }
    if (!tool) return;
    if (tool.hook === "PreToolUse") observeInvocation(turn.invocations, tool.key, "pre");
    if (tool.hook === "PostToolUse")
      this.attention.complete(
        observeInvocation(turn.invocations, tool.key, "complete"),
        "hook",
        Date.now(),
      );
    if (tool.hook !== "PermissionRequest") return;
    turn.finalizerRevision++;
    // This hold starts before execution. A fresh interrupt may retire it during arbitration.
    const settle = this.attention.begin(observeInvocation(turn.invocations, tool.key, "request"), {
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
    const record = permissionRecord(this.nativeSessionId(), row);
    if (!record) return;
    const { nativeSessionId, turnId, threadId, payload, timestamp } = record;
    if (payload["type"] === "task_started") {
      const owner = this.resolveOwner(turnId);
      if (owner && owner !== this.turn?.owner) this.admit(owner, turnId, nativeSessionId, path);
      return;
    }
    const turn = this.turn;
    if (!turn || turn.turnId !== turnId || !this.isLive(turn)) return;
    if (typeof timestamp !== "string") return;
    const at = Date.parse(timestamp);
    if (!Number.isFinite(at)) return;
    if (isTurnEndPayload(payload)) return this.captureRolloutEnd(turn, path, at);
    if (turn.rolloutPath !== path) return;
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
    const releaseEarly = this.ambiguousRequests?.captureEnding(turn, path, at);
    const tracked = this.attention.tracksTurnEnd;
    const accepts = () => turn.rolloutPath === path && this.attention.acceptsEndingAt(at);
    if (tracked ? !accepts() : !releaseEarly) return;
    const revision = turn.finalizerRevision;
    return () => {
      if (turn.finalizerRevision !== revision || !this.isLive(turn) || (tracked && !accepts()))
        return;
      releaseEarly?.();
      if (!tracked) return;
      this.turn = undefined;
      this.lastRolloutEnd = turn;
      this.attention.end("transcript", true, "rollout_turn_ended");
    };
  }

  private isLive(turn: Turn): boolean {
    return this.turn === turn && this.ownsNativeTurn(turn);
  }

  private ownsNativeTurn(turn: Turn): boolean {
    return (
      turn.nativeSessionId === this.nativeSessionId() &&
      this.resolveOwner(turn.turnId) === turn.owner
    );
  }

  private unmatchedStop(event: RawApprovalHook): HookFinalizer | undefined {
    // An early Stop may finish its listener after identification. Ending the
    // turn here would prevent its next, identified Stop from releasing input.
    return event.hook_event_name === "Stop"
      ? () =>
          this.ambiguousRequests?.holdsInput ? permissionStopReason : !this.attention.holdsInput
      : undefined;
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
