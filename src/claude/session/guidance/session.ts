/**
 * Holds a Claude `Stop` while guidance is still queued behind the turn it ends (PRD §6.5,
 * C-HOOK-24). The held `hook_turn_ended` is an ignored status decision, and so is Claude's idle
 * composer while guidance is still being screened or unheard; each names what it waits on. The
 * next `Stop`, the idle composer once nothing is undecided, guidance that is all blocked or
 * unheard, or the hang limit ends the turn. The last two name their cause on the decision that
 * marks the session ready, unless a prompt has blocked it, and the hang limit also reports
 * `queued_turn_unconfirmed`. A matching StopFailure or transcript interrupt also ends the turn.
 */
import type { ElwoodActivityEvent } from "../../../core/activity/index.ts";
import { runContained } from "../../../core/contained.ts";
import { queuedTurnUnconfirmedWarning } from "../../../core/warnings/queued-turn.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../../runtime/status-evidence.ts";
import type { ClaudeHookEvent } from "../../hooks/index.ts";
import type { ClaudeHookEventName } from "../../hooks/names.ts";
import { claudePromptId } from "../../hooks/prompt-id.ts";
import { isClaudeInterruptRecord } from "../../transcript/interrupt.ts";
import { ClaudeNativeTurnSession } from "../native-turns/session.ts";
import { claudePromptStopBoundary } from "../prompt-activity.ts";
import {
  type ClaudeGuidanceLedger,
  type GuidanceAnswer,
  type GuidanceHold,
  type GuidanceRelease,
  openGuidanceLedger,
} from "./ledger.ts";

/** Why a hold ignores evidence that would mark the session ready. */
const holdReasons: Readonly<Record<GuidanceHold, string>> = {
  queued: "Claude runs the guidance queued at this Stop as a new turn",
  screening: "a UserPromptSubmit handler is still screening guidance",
  unheard: "input written into the turn has not fired its UserPromptSubmit",
};
/** What ended a hold that neither the next `Stop` nor Claude's idle composer ended. */
const releaseReasons: Readonly<Record<GuidanceRelease, string>> = {
  blocked: "the guidance held at the Stop was blocked",
  unheard: "input written into the turn never fired its UserPromptSubmit",
  hung: "no queued turn ended within the hang limit",
};
/** Hooks after which Claude makes its next model request, delivering allowed guidance. */
const toolEnds: ReadonlySet<ClaudeHookEventName> = new Set<ClaudeHookEventName>([
  "PostToolUse",
  "PostToolUseFailure",
  "PostToolBatch",
]);

export abstract class ClaudeGuidanceSession extends ClaudeNativeTurnSession {
  private ledger: ClaudeGuidanceLedger | undefined;
  readonly suspendGuidanceTurn = claudePromptStopBoundary(this.promptSubmissions);

  /**
   * Built on first use, because the base constructor wires callbacks into methods this class
   * overrides before this class's fields are initialized.
   */
  private get guidance(): ClaudeGuidanceLedger {
    this.ledger ??= openGuidanceLedger(this.closing.signal, (cause) => this.releaseHeldStop(cause));
    return this.ledger;
  }

  /** Records a hook as it arrives; a queued `UserPromptSubmit` returns its handler's answer. */
  recordGuidanceHook(event: ClaudeHookEvent): GuidanceAnswer | undefined {
    if (toolEnds.has(event.hook_event_name)) this.guidance.toolBoundary();
    if (event.hook_event_name !== "UserPromptSubmit") return undefined;
    const retired = this.retiredClaudeSubmit(event);
    if (retired === "stale") return undefined;
    return this.guidance.heard(claudePromptId(event["prompt_id"]), retired === "fresh");
  }

  /** `StopCompletion` reports each physical submission Elwood makes inside a Claude turn. */
  noteMidTurnSubmission(): void {
    this.guidance.written();
  }

  /** A matching native ending can clear the turn’s question or permission dialog. */
  private permissionOrQuestionBlockActive = false;
  readonly observeNativeTurnAttention = (event: ElwoodActivityEvent): void => {
    if (event.kind === "attention")
      this.permissionOrQuestionBlockActive =
        event.label === "claude-permission-dialog" || event.label === "claude-question-dialog";
  };

  canAcceptClaudeEnd(turnId: string | undefined): boolean {
    return this.nativeTurns.canAcceptEnd(turnId, this.guidance.isHoldingStop);
  }

  /** A Stop superseded during its callback still settles the old guidance ledger. */
  submitStop(
    turnId: string | undefined,
    boundary: { readonly submissionSuperseded: boolean; readonly wasReadyAtBoundary: boolean },
  ): void {
    if (boundary.submissionSuperseded) {
      this.holdClaudeEnd(turnId);
      return;
    }
    if (boundary.wasReadyAtBoundary) this.observeUnseenClaudeStop(turnId);
    const hold = this.holdClaudeEnd(turnId);
    if (hold === undefined) this.finishClaudeTurn(turnId, "hook_turn_ended");
    else this.statusEngine.submit("hook_turn_ended", { holdReason: holdReasons[hold] });
  }

  private holdClaudeEnd(turnId: string | undefined): GuidanceHold | undefined {
    const hold = this.guidance.holdStop(turnId);
    if (hold !== undefined) this.nativeTurns.holdEnd(turnId);
    return hold;
  }

  submitStopFailure(turnId: string | undefined): void {
    if (!(this.everReady && this.nativeTurns.canAcceptEnd(turnId))) return;
    this.guidance.holdStop(undefined);
    this.finishClaudeTurn(turnId, "hook_turn_ended");
  }

  override observeClaudeTurnRecord(item: unknown, turnId: string | undefined): void {
    if (!isClaudeInterruptRecord(item)) {
      super.observeClaudeTurnRecord(item, turnId);
      return;
    }
    if (turnId === undefined || !this.nativeTurns.ownsActiveTurn(turnId)) return;
    this.guidance.holdStop(undefined);
    this.finishClaudeTurn(turnId, "transcript_turn_ended");
  }

  private finishClaudeTurn(
    turnId: string | undefined,
    evidence: "hook_turn_ended" | "transcript_turn_ended",
  ): void {
    const clears =
      this.status === "blocked" &&
      this.permissionOrQuestionBlockActive &&
      turnId !== undefined &&
      turnId === this.nativeTurns.currentTurnId;
    this.nativeTurns.ended(turnId);
    if (clears) this.clearBlockedStatusAtTurnEnd(evidence);
    else this.submitEvidence(evidence);
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible?: boolean,
    cause?: string,
  ): StatusDecision {
    if (kind === "blocking_prompt_cleared") this.permissionOrQuestionBlockActive = false;
    if (kind === "rendered_turn_started" && this.status === "ready")
      this.nativeTurns.advanceOwner();
    const hold = kind === "rendered_turn_ended" ? this.guidance.holdRenderedEnd() : undefined;
    if (hold !== undefined)
      return this.statusEngine.submit(kind, { holdReason: holdReasons[hold] });
    return super.submitEvidence(kind, workingVisible, cause);
  }

  /** Runs from the ledger's timers and hook answers, so a throwing observer stays contained. */
  private releaseHeldStop(cause: GuidanceRelease): void {
    if (!this.nativeTurns.ownsGuidanceHold) return;
    if (cause === "hung") this.emitWarningLater(queuedTurnUnconfirmedWarning(this.elwoodSessionId));
    runContained(() => void this.submitEvidence("hook_turn_ended", false, releaseReasons[cause]));
  }
}
