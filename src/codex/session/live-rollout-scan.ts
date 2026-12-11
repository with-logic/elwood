/** Apply live Codex status after the verified rollout scan reconciles its boundaries (§7A.3). */
import { confirmNativeBoundary } from "../../core/simple/native-boundary.ts";
import type { SubmissionIdentity } from "../../runtime/session/submission-ledger.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import type { CodexRolloutBoundary } from "../transcript/turn-end.ts";
import { CodexPromptSession } from "./prompt-session.ts";

type RootEnd = Extract<CodexRolloutBoundary, { phase: "end" }>;
type ScanEnd = {
  readonly boundary: RootEnd;
  readonly submission: SubmissionIdentity | undefined;
};

export abstract class CodexLiveRolloutScanSession extends CodexPromptSession {
  private currentRoot: { turnId: string; submission: SubmissionIdentity | undefined } | undefined;
  private lastVerifiedTurnId: string | undefined;
  private latestEnd: RootEnd | undefined;
  private pendingEnd: ScanEnd | undefined;
  private pendingClearance: { cause: string | undefined } | undefined;
  private heldRenderedTurnId: string | undefined;

  readonly liveRollout = {
    observeEnd: (boundary: RootEnd) => this.observeLiveRolloutEnd(boundary),
    settle: (caughtUp: () => boolean) => this.settleLiveRolloutScan(caughtUp),
  };

  private get physicalSubmission(): SubmissionIdentity | undefined {
    return this.submissionLedger.pendingEnter ?? this.submissionLedger.current;
  }

  override observeVerifiedRootStart(turnId: string): void {
    super.observeVerifiedRootStart(turnId);
    if (!this.everReady || this.closing.signal.aborted || this.lastVerifiedTurnId === turnId)
      return;
    this.lastVerifiedTurnId = turnId;
    this.currentRoot = { turnId, submission: this.physicalSubmission };
    this.latestEnd = undefined;
    this.pendingEnd = undefined;
    this.heldRenderedTurnId = undefined;
    const clearance = this.pendingClearance;
    this.pendingClearance = undefined;
    if (clearance && !this.clearanceBlocked())
      super.submitEvidence("blocking_prompt_cleared", true, clearance.cause);
    super.submitEvidence("rollout_turn_started", false, "task_started");
  }

  observeLiveRolloutEnd(boundary: RootEnd): void {
    if (!this.everReady || this.closing.signal.aborted) return;
    this.latestEnd = boundary;
    if (this.currentRoot?.turnId === boundary.turnId)
      this.pendingEnd = { boundary, submission: this.currentRoot.submission };
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible?: boolean,
    cause?: string,
  ): StatusDecision {
    const idleClearance = kind === "blocking_prompt_cleared" && !workingVisible;
    const rolloutReady = kind === "rollout_turn_ended" && this.latestEnd !== undefined;
    // Permission clearance reports readiness from the record callback. Wait for the
    // scan frontier even when the permission was established before live tracking.
    if ((rolloutReady || idleClearance) && this.latestEnd && !this.currentRoot)
      this.pendingEnd = { boundary: this.latestEnd, submission: this.physicalSubmission };
    const defersClearance = idleClearance && (this.pendingEnd || this.latestEnd);
    if (defersClearance) this.pendingClearance = { cause };
    const heldRender = kind === "rendered_turn_ended" && this.pendingEnd;
    if (heldRender) this.heldRenderedTurnId = heldRender.boundary.turnId;
    if (rolloutReady || defersClearance || heldRender)
      return this.statusEngine.submit(kind, { holdReason: "the rollout scan has not settled" });
    return super.submitEvidence(kind, workingVisible, cause);
  }

  settleLiveRolloutScan(caughtUp: () => boolean): void {
    this.latestEnd = undefined;
    const end = this.pendingEnd;
    if (!end) return;
    const submissionIsUnchanged = end.submission === this.physicalSubmission;
    const clearance = this.pendingClearance;
    const inputIsBlocked = clearance ? this.clearanceBlocked() : this.queuedInputBlocked();
    if (!submissionIsUnchanged || inputIsBlocked) return;
    if (!caughtUp()) return;
    const publishHeldRender = this.heldRenderedTurnId === end.boundary.turnId;
    this.heldRenderedTurnId = undefined;
    this.pendingEnd = undefined;
    this.pendingClearance = undefined;
    this.currentRoot = undefined;
    try {
      if (clearance) super.submitEvidence("blocking_prompt_cleared", false, clearance.cause);
      else super.submitEvidence("rollout_turn_ended", false, end.boundary.type);
    } finally {
      // Hookless turn consumers need the previously held frame after ready is committed.
      if (
        publishHeldRender &&
        this.status === "ready" &&
        end.submission === this.physicalSubmission
      )
        confirmNativeBoundary(this, { kind: "rendered", turnId: end.boundary.turnId });
    }
  }

  /** The held status is the transition this clearance is waiting to publish. */
  private clearanceBlocked(): boolean {
    return (
      this.closing.signal.aborted ||
      this.inputBlocking ||
      this.automationInputBlocking ||
      this.permissionAttention?.holdsInput === true
    );
  }
}
