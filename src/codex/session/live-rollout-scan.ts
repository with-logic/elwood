/** Apply live Codex status after the verified rollout scan reconciles its boundaries (§7A.3). */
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
    this.pendingEnd = undefined;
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
    if (kind !== "rollout_turn_ended" || !this.latestEnd)
      return super.submitEvidence(kind, workingVisible, cause);
    // Permission clearance reports readiness from the record callback. Wait for the
    // scan frontier even when the permission was established before live tracking.
    if (!this.currentRoot)
      this.pendingEnd = { boundary: this.latestEnd, submission: this.physicalSubmission };
    return this.statusEngine.submit(kind, { holdReason: "the rollout scan has not settled" });
  }

  settleLiveRolloutScan(caughtUp: () => boolean): void {
    this.latestEnd = undefined;
    const end = this.pendingEnd;
    if (!end || this.queuedInputBlocked() || end.submission !== this.physicalSubmission) return;
    if (!caughtUp()) return;
    this.pendingEnd = undefined;
    this.currentRoot = undefined;
    super.submitEvidence("rollout_turn_ended", false, end.boundary.type);
  }
}
