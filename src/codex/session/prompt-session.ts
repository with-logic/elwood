/** Bind prompt confirmation to Codex hooks and fresh rendered edges (PRD §5.3, §5.7). */
import { runContained } from "../../core/contained.ts";
import type { ElwoodDeliveryOutcome } from "../../core/delivery/types.ts";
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
import { permissionStopReason } from "./approval/types.ts";
import { DeferredRootStarts } from "./deferred-root-starts.ts";
import { ExpiredCodexPrompts } from "./expired-prompts.ts";
import { CodexInputConfirmation } from "./input-confirmation.ts";
import { CodexNativeTurns } from "./native-turns.ts";
import { CodexPromptReceipt } from "./prompt-receipt.ts";
import { CodexSharedTurnEchoes } from "./shared-turn-echoes.ts";
import { readinessHoldContext, turnEvidence } from "./turn-evidence.ts";

export abstract class CodexPromptSession extends AgentSessionBase {
  abstract override emitWarnings(warnings: readonly ElwoodWarningEvent[]): void;
  abstract readonly scanTranscript: () => void;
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
  readonly inputConfirmation = new CodexInputConfirmation(this);
  protected override beforeInterruptEscape = this.inputConfirmation.revokeUncheckedRecovery;
  private readonly nativeTurns = new CodexNativeTurns(this.submissionLedger);
  readonly noteSharedEnter = this.nativeTurns.noteSharedEnter;
  private readonly deferredStarts = new DeferredRootStarts(this.submissionLedger);
  private readonly expiredPrompts = new ExpiredCodexPrompts();
  protected override createPromptReceipt(publish: (outcome: ElwoodDeliveryOutcome) => void) {
    return new CodexPromptReceipt(publish, this.closing.signal, (receipt, digest, hint) =>
      this.expiredPrompts.captureExpiry(this.submissionLedger, digest, hint, () =>
        this.promptSubmissions?.expire(receipt),
      ),
    );
  }
  abstract readonly rootNativeSessionId: () => string | undefined;
  readonly acceptsRolloutSession = (nativeSessionId: string): boolean =>
    (this.rootNativeSessionId() || nativeSessionId) === nativeSessionId;
  observePromptSubmit(event: CodexHookEventFor<"UserPromptSubmit">) {
    const { session_id, turn_id, prompt } = event;
    if (!(this.acceptsRolloutSession(session_id) && this.nativeTurns.acceptsRootTurnId(turn_id)))
      return undefined;
    this.inputConfirmation.revokeUncheckedRecovery();
    const digest = this.expiredPrompts.candidateDigest(this, prompt);
    const echo = { turnId: turn_id, prompt, submittedDigest: digest };
    const queued = this.inputConfirmation.takeQueued(echo);
    const expired =
      queued || digest === undefined ? undefined : this.expiredPrompts.classify(digest);
    if (expired === "superseded") {
      this.nativeTurns.disown(turn_id);
      return undefined;
    }
    recordNativeTurn(this, turn_id);
    const shared =
      !this.promptSubmissions &&
      this.sharedTurnEchoes.resumedEcho(event, this.rootNativeSessionId());
    const matched =
      this.inputConfirmation.observeSubmit(echo, shared, queued) ??
      (expired === "still_owned" ? this.submissionLedger.current : undefined);
    this.nativeTurns.submitted(turn_id, matched, queued);
    if (matched) {
      this.expiredPrompts.confirmedEnter = matched;
      if (this.deferredStarts.confirm(matched, turn_id))
        this.observeVerifiedBoundary({ phase: "start", type: "task_started", turnId: turn_id });
    }
    return queued ? "queued" : "ordinary";
  }
  readonly resolvePermissionOwner = (turnId: string) => this.nativeTurns.resolveLiveOwner(turnId);
  readonly ambiguousPermissionOwner = (turnId: string) =>
    this.nativeTurns.ambiguousPermissionOwner(turnId) ??
    (this.nativeTurns.acceptsRootTurnId(turnId)
      ? this.expiredPrompts.unidentifiedEnter(this.submissionLedger)
      : undefined);
  captureStop(event: CodexHookEventFor<"Stop">) {
    const canShare = () => !("agent_id" in event || this.permissionAttention?.holdsInput);
    const ownsTurn = this.nativeTurns.captureStop(event.turn_id, canShare);
    const matchesRoot = this.nativeTurns.captureStop(event.turn_id);
    const ownsWriteFence = this.stopCompletion.captureCallerWriteFence();
    return () => {
      const live = this.acceptsRolloutSession(event.session_id);
      const eligible = live && !this.deferredStarts.waiting && ownsWriteFence();
      if (eligible && ownsTurn()) return undefined;
      if (eligible && !("agent_id" in event) && matchesRoot()) return permissionStopReason;
      return "the Stop no longer owns the current Codex submission";
    };
  }
  readonly ignoreStop = (holdReason: string) =>
    void this.statusEngine.submit("hook_turn_ended", { holdReason });
  settleOwnedStop(ownsStop: () => boolean): void {
    try {
      this.submitEvidence("hook_turn_ended");
    } finally {
      if (this.status === "ready" && ownsStop()) this.nativeTurns.markEnded();
    }
  }
  observeVerifiedBoundary(
    boundary: CodexRolloutBoundary,
    finalize?: () => void,
  ): (() => void) | undefined {
    if (this.closing.signal.aborted) return undefined;
    this.inputConfirmation.revokeUncheckedRecovery();
    switch (boundary.phase) {
      case "end":
        if (this.deferredStarts.waiting) return undefined;
        return this.nativeTurns.observeEnd(boundary, finalize);
      case "start": {
        const { turnId } = boundary;
        if (!this.nativeTurns.acceptsRootTurnId(turnId)) return undefined;
        const physicalEnter = this.inputConfirmation.identifyEnterFromStart(turnId);
        const needsDistinguishingEcho =
          physicalEnter &&
          this.expiredPrompts.hasHistory &&
          !this.nativeTurns.resolveLiveOwner(turnId);
        if (needsDistinguishingEcho) {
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
    }
  }
  readonly captureHeldEnd = () => this.nativeTurns.captureHeldEnd();
  retryHeldEnd: (() => void) | undefined;
  settleVerifiedRollout(caughtUp: () => boolean): void {
    if (this.everReady && !this.closing.signal.aborted)
      this.nativeTurns.settleEnd({
        isCaughtUp: () => caughtUp() && !this.closing.signal.aborted,
        isInputBlocked: () => this.queuedInputBlocked("verified_rollout_end"),
        recordHold: () =>
          this.statusEngine.submit("rollout_turn_ended", { holdReason: "input is still blocked" }),
        apply: (cause) => {
          this.inputConfirmation.turnEnded();
          this.statusEngine.submit("rollout_turn_ended", { cause, verifiedInputClear: true });
        },
      });
  }
  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible = false,
    cause?: string,
  ): StatusDecision {
    const owner = this.submissionLedger.pendingEnter ?? this.submissionLedger.current;
    if (kind === "rendered_turn_ended" && owner && this.nativeTurns.hasVerifiedCompletionRoot) {
      // Give the verified end the same bounded scan opportunity as a Stop.
      runContained(this.scanTranscript);
      if (!this.submissionLedger.owns(owner))
        return this.statusEngine.submit(kind, {
          holdReason: "a newer Codex submission owns the turn",
        });
    }
    const evidence = turnEvidence(kind, this.status, workingVisible);
    const held = this.everReady && this.permissionAttention?.holdsInput;
    const context = readinessHoldContext(evidence, held);
    // Only the owning rollout can retry its ending after a permission clears.
    if (context && this.nativeTurns.hasPendingEnd) return this.statusEngine.submit(kind, context);
    const confirmation = this.inputConfirmation;
    if (kind === "rendered_turn_started") confirmation.observeWorking();
    const { turnEndEvidence, clearanceEvidence } = evidence;
    // Startup can clear a gate onto a boot spinner before the first prompt is writable.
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
