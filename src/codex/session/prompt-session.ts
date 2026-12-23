/** Bind prompt confirmation to Codex hooks and fresh rendered edges (PRD §5.3, §5.7). */
import { recordNativeTurn } from "../../core/simple/submission-context.ts";
import type { TurnStateWatcher } from "../../core/turn-state.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import { screenUnrecognizedWarning } from "../../core/warnings/screen.ts";
import { createOnceWhileLiveReporter } from "../../core/warnings/session.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import { captureRenderProgress } from "../../terminal/cursor.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";
import { createCodexNativeComposerInput } from "../screen/staged-input.ts";
import type { CodexRolloutBoundary } from "../transcript/rollout-boundary.ts";
import { DeferredRootStarts } from "./deferred-root-starts.ts";
import { ExpiredCodexPrompts } from "./expired-prompts.ts";
import { captureStopFence } from "./hook-stop-lifecycle.ts";
import { CodexInputConfirmation } from "./input-confirmation.ts";
import { CodexNativeTurns } from "./native-turns.ts";
import { bindPromptReceipt } from "./prompt-receipt.ts";
import { CodexRenderedEnd } from "./rendered-end.ts";
import { CodexSharedTurnEchoes } from "./shared-turn-echoes.ts";
import { readinessHoldContext, settleVerifiedEnd, turnEvidence } from "./turn-evidence.ts";
export abstract class CodexPromptSession extends AgentSessionBase {
  abstract override emitWarnings(warnings: readonly ElwoodWarningEvent[]): void;
  abstract readonly scanTranscript: () => boolean;
  protected abstract readonly renderedTurn: TurnStateWatcher;
  protected readonly composerInput = createCodexNativeComposerInput(
    this.terminal,
    createOnceWhileLiveReporter(
      this,
      () => !this.closing.signal.aborted,
      () => screenUnrecognizedWarning(this.elwoodSessionId, "codex", "composer_footer"),
    ),
  );
  readonly sharedTurnEchoes = new CodexSharedTurnEchoes();
  private readonly retainedTurnEchoes = new CodexSharedTurnEchoes();
  readonly inputConfirmation: CodexInputConfirmation = new CodexInputConfirmation(this);
  protected override beforeInterruptEscape = this.inputConfirmation.revokeUncheckedRecovery;
  private readonly nativeTurns = new CodexNativeTurns(
    this.submissionLedger,
    this.inputConfirmation.noteQueuedDraftOwnerEnded,
  );
  private readonly renderedEnd = new CodexRenderedEnd(this, this.nativeTurns);
  readonly noteSharedEnter = this.nativeTurns.noteSharedEnter;
  private readonly deferredStarts = new DeferredRootStarts(this.submissionLedger);
  private readonly expiredPrompts = new ExpiredCodexPrompts();
  readonly observeRetainedRollout = (turnId: string, prompt: string, recordedAt: number) => {
    const claim = this.inputConfirmation.retainedRollout(turnId, prompt, recordedAt);
    if (!claim || this.expiredPrompts.classify(claim.digest)) return;
    if (!claim.deferredOwner) return claim.confirm();
    if (!this.deferredStarts.confirmCommitted(claim.deferredOwner, turnId)) return;
    this.nativeTurns.submitted(turnId, claim.deferredOwner);
    claim.confirm();
    this.observeVerifiedBoundary({ phase: "start", type: "task_started", turnId });
  };
  protected override readonly createPromptReceipt = bindPromptReceipt(
    this.closing.signal,
    this.expiredPrompts,
    this.submissionLedger,
    (receipt) => this.promptSubmissions?.expire(receipt),
  );
  abstract readonly rootNativeSessionId: () => string | undefined;
  readonly acceptsRolloutSession = (nativeSessionId: string): boolean =>
    (this.rootNativeSessionId() || nativeSessionId) === nativeSessionId;
  observePromptSubmit(event: CodexHookEventFor<"UserPromptSubmit">) {
    const { session_id, turn_id, prompt } = event;
    if (!this.acceptsRolloutSession(session_id)) return undefined;
    const recoveryDigest = this.inputConfirmation.rejectQueuedRetry(turn_id, prompt);
    if (!this.nativeTurns.acceptsRootTurnId(turn_id)) return undefined;
    const digest = this.expiredPrompts.candidateDigest(this, prompt, recoveryDigest);
    const echo = { turnId: turn_id, prompt, submittedDigest: recoveryDigest ?? digest };
    const expired = digest === undefined ? undefined : this.expiredPrompts.classify(digest);
    const queuedDigest = this.inputConfirmation.takeQueued(echo, expired !== undefined);
    const queued = queuedDigest !== undefined;
    this.inputConfirmation.observeRecoverySubmit(turn_id, queuedDigest);
    if (!queued && expired === "superseded") {
      this.nativeTurns.disown(turn_id);
      return undefined;
    }
    recordNativeTurn(this, turn_id);
    const retainedOnly = this.promptSubmissions !== undefined;
    const echoes = retainedOnly ? this.retainedTurnEchoes : this.sharedTurnEchoes;
    const shared =
      echoes.recordPhysicalEcho(event, this.rootNativeSessionId()) &&
      (retainedOnly ? "retained" : true);
    const matched =
      this.inputConfirmation.observeSubmit(echo, shared, queued) ??
      (!queued && expired === "still_owned" ? this.submissionLedger.current : undefined);
    this.nativeTurns.submitted(turn_id, matched, queued);
    if (matched) {
      this.expiredPrompts.confirmedEnter = matched;
      if (this.deferredStarts.confirm(matched, turn_id))
        this.observeVerifiedBoundary({ phase: "start", type: "task_started", turnId: turn_id });
    }
    return queued ? "queued" : "ordinary";
  }
  readonly resolvePermissionOwner = (turnId: string) => this.nativeTurns.resolveRootOwner(turnId);
  readonly ambiguousPermissionOwner = (turnId: string) =>
    this.nativeTurns.ambiguousPermissionOwner(turnId) ??
    (this.nativeTurns.acceptsRootTurnId(turnId)
      ? this.expiredPrompts.unidentifiedEnter(this.submissionLedger)
      : undefined);
  captureStop(event: CodexHookEventFor<"Stop">) {
    const ownsWriteFence = this.stopCompletion.captureCallerWriteFence();
    return captureStopFence(
      this.nativeTurns,
      event,
      () => !this.permissionAttention?.holdsInput,
      () =>
        this.acceptsRolloutSession(event.session_id) &&
        !this.deferredStarts.waiting &&
        ownsWriteFence(),
    );
  }
  readonly ignoreStop = (holdReason: string) =>
    void this.statusEngine.submit("hook_turn_ended", { holdReason });
  settleOwnedStop(ownsStop: () => boolean, rootStop: boolean): void {
    try {
      this.submitEvidence("hook_turn_ended");
    } finally {
      if (this.status === "ready" && ownsStop()) this.nativeTurns.markEnded(rootStop);
    }
  }
  observeVerifiedBoundary(
    boundary: CodexRolloutBoundary,
    finalize?: () => void,
  ): (() => void) | undefined {
    if (this.closing.signal.aborted) return undefined;
    const { turnId } = boundary;
    this.inputConfirmation.observeRolloutBoundary(boundary.phase, turnId);
    if (boundary.phase === "end" && !this.deferredStarts.waiting) {
      const needsProof = this.inputConfirmation.awaitsQueuedOwnerEnd(turnId);
      return this.nativeTurns.observeEnd(boundary, finalize, needsProof);
    }
    if (boundary.phase === "end" || !this.nativeTurns.acceptsRootTurnId(turnId)) return undefined;
    const physicalEnter = this.inputConfirmation.identifyEnterFromStart(turnId);
    if (
      physicalEnter &&
      this.expiredPrompts.hasHistory &&
      !this.nativeTurns.resolveRootOwner(turnId)
    ) {
      this.deferredStarts.remember(physicalEnter, turnId);
      return undefined;
    }
    const admitted = this.nativeTurns.started(turnId, physicalEnter, () => {
      const holdReason = "a successor started in the same rollout";
      this.statusEngine.submit("rollout_turn_ended", { holdReason });
    });
    this.inputConfirmation.observeVerifiedRootStart(turnId, admitted);
    if (admitted) {
      const progress = captureRenderProgress(this.terminal, "pty");
      this.renderedTurn.verifiedRootStarted(turnId, progress);
      this.submitEvidence("rollout_turn_started", false, boundary.type);
    }
    return undefined;
  }
  readonly captureHeldEnd = () => this.nativeTurns.captureHeldEnd();
  retryHeldEnd: (() => void) | undefined;
  settleVerifiedRollout(caughtUp: () => boolean): void {
    if (this.everReady && !this.closing.signal.aborted)
      settleVerifiedEnd(this.nativeTurns, this.inputConfirmation, this.statusEngine, {
        isCaughtUp: () => caughtUp() && !this.closing.signal.aborted,
        isInputBlocked: () => this.queuedInputBlocked("verified_rollout_end"),
      });
    this.renderedEnd.settle();
  }
  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible = false,
    cause?: string,
  ): StatusDecision {
    const owner = this.submissionLedger.pendingEnter ?? this.submissionLedger.current;
    const evidence = turnEvidence(kind, this.status, workingVisible);
    const holdReason = this.renderedEnd.observe(kind, evidence, owner);
    if (holdReason) return this.statusEngine.submit(kind, { holdReason });
    const held = this.everReady && this.permissionAttention?.holdsInput;
    const context = readinessHoldContext(evidence, held);
    const hasPendingEnd = this.nativeTurns.resolveCompletionRoot()?.ending !== undefined;
    if (context && hasPendingEnd && !this.renderedEnd.isStandingIn)
      return this.statusEngine.submit(kind, context);
    const confirmation = this.inputConfirmation;
    if (kind === "rendered_turn_started") confirmation.observeWorking();
    const { turnEndEvidence, clearanceEvidence } = evidence;
    if (clearanceEvidence && workingVisible && this.everReady) confirmation.observeWorking();
    if ((turnEndEvidence && this.status !== "blocked") || (clearanceEvidence && !workingVisible))
      confirmation.turnEnded(turnEndEvidence);
    try {
      return super.submitEvidence(kind, workingVisible, cause);
    } finally {
      if (
        turnEndEvidence &&
        kind !== "hook_turn_ended" &&
        owner &&
        this.submissionLedger.owns(owner) &&
        this.status === "ready"
      )
        this.nativeTurns.markEnded();
    }
  }
}
