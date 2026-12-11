/** Codex rollout turn boundaries and fallback to hook or rendered evidence (PRD §7A.3, C-CODEX-30). */
import { createOnceWhileLiveReporter } from "../../core/warnings/session.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";
import { matchesOnlyCodexTurnDialogs } from "../screen-table.ts";
import { type CodexRolloutBoundary, rolloutBoundaryPhase } from "../transcript/turn-end.ts";
import type { CodexInputConfirmation } from "./input-confirmation.ts";
import { CodexTurnFallback, confirmDeferredRender } from "./turn-fallback.ts";
import type { CodexEventMap } from "./types.ts";
import { codexTurnObserverFailedWarning } from "./warnings.ts";

type HookTurn = Pick<CodexHookEventFor<"Stop">, "session_id" | "turn_id">;

export abstract class CodexTurnSession extends AgentSessionBase {
  protected abstract readonly emitter: Pick<TypedEmitter<CodexEventMap>, "observeErrors">;
  abstract readonly inputConfirmation: Pick<
    CodexInputConfirmation,
    "turnStarted" | "turnEnded" | "awaitsSuccessor"
  >;
  abstract readonly scanTranscript: () => void;
  private activeTurnId: string | undefined;
  private endedTurnId: string | undefined;
  private stopOwner: { turnId: string; unchanged: () => boolean } | undefined;
  private rolloutStarted = false;
  private boundaryGeneration = 0;
  // Queue admission can precede startup readiness. Only a physical Enter owns the next turn.
  private submissionGenerationUnchanged = this.stopCompletion.captureSubmissionGeneration();
  private readonly fallback = new CodexTurnFallback();

  private readonly reportTurnObserverFailure = createOnceWhileLiveReporter(
    { emitWarnings: (warnings) => this.emitWarnings(warnings) },
    () => !this.closing.signal.aborted,
    () => codexTurnObserverFailedWarning(this.elwoodSessionId),
  );

  private observeTurnStatus<T>(apply: () => T): T {
    return this.emitter.observeErrors(this.reportTurnObserverFailure, apply, true);
  }

  private retireTurn(preserveSubmission: boolean): void {
    this.fallback.cancel();
    this.endedTurnId = this.activeTurnId ?? this.endedTurnId;
    this.activeTurnId = undefined;
    this.rolloutStarted = false;
    if (!preserveSubmission)
      this.submissionGenerationUnchanged = this.stopCompletion.captureSubmissionGeneration();
    this.inputConfirmation.turnEnded();
  }

  observeSubmitHook({
    session_id: nativeSessionId,
    turn_id: turnId,
    prompt,
  }: CodexHookEventFor<"UserPromptSubmit">): void {
    if (this.isForeignSession(nativeSessionId) || turnId === this.endedTurnId) return;
    if (this.activeTurnId !== turnId) {
      this.fallback.cancel();
      this.rolloutStarted = false;
      this.activeTurnId = turnId;
    }
    this.inputConfirmation.turnStarted({ turnId, source: "hook", prompt });
  }

  private isForeignSession(nativeSessionId: string): boolean {
    const native = this.record.codex.resumeId;
    return native !== undefined && nativeSessionId !== native;
  }

  /** The matching rollout end inherits its unblocked Stop's physical submission guard. */
  retainStopOwner(hook: HookTurn, unchanged: () => boolean): void {
    if (!this.isForeignSession(hook.session_id))
      this.stopOwner = { turnId: hook.turn_id, unchanged };
  }

  observeStopHook({ session_id: nativeSessionId, turn_id: turnId }: HookTurn): void {
    if (this.isForeignSession(nativeSessionId)) return;
    if (this.endedTurnId === turnId) return;
    if (this.activeTurnId && this.activeTurnId !== turnId) {
      // Hook-only sessions still expose Stop readiness. The mismatched Stop
      // cannot retire the current submission or a turn confirmed by the rollout.
      if (!this.rolloutStarted) super.submitEvidence("hook_turn_ended");
      return;
    }
    this.submitEvidence("hook_turn_ended");
  }

  observeRolloutBoundary(boundary: CodexRolloutBoundary, rules: readonly string[]): void {
    const { type, turnId } = boundary;
    if (this.closing.signal.aborted || this.endedTurnId === turnId) return;
    if (rolloutBoundaryPhase[type] === "start") {
      this.boundaryGeneration++;
      this.fallback.cancel();
      this.activeTurnId = turnId;
      this.rolloutStarted = true;
      this.inputConfirmation.turnStarted({ turnId, source: "rollout" });
      this.submitEvidence("rollout_turn_started", false, type);
      return;
    }
    if (turnId !== this.activeTurnId) return;
    this.boundaryGeneration++;
    const superseded =
      this.inputConfirmation.awaitsSuccessor ||
      (this.stopOwner?.turnId === turnId && !this.stopOwner.unchanged());
    const renderedTurnId = this.fallback.renderedTurnId;
    this.retireTurn(superseded);
    if (superseded) return;
    if (this.status === "blocked") {
      if (this.inputBlocking && !matchesOnlyCodexTurnDialogs(rules)) return;
      // The native end retires this turn's input hold. Startup and automation
      // holds are checked independently by the lifecycle engine.
      this.inputBlocking = false;
    }
    confirmDeferredRender(this, renderedTurnId, () =>
      this.submitEvidence("rollout_turn_ended", false, type),
    );
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible = false,
    cause?: string,
  ): StatusDecision {
    if (kind === "rollout_turn_started" || kind === "rollout_turn_ended")
      return this.observeTurnStatus(() => super.submitEvidence(kind, workingVisible, cause));
    if (kind === "caller_submitted") this.fallback.cancel();
    if (kind === "initial_ready" && (!this.submissionGenerationUnchanged() || this.activeTurnId))
      return this.statusEngine.submit(kind, { holdReason: "Codex already has a submitted turn" });
    if (
      (kind === "rendered_turn_started" || kind === "rendered_turn_ended") &&
      this.scanSupersedesFrame(kind)
    )
      return this.statusEngine.submit(kind, {
        holdReason: "a committed rollout boundary supersedes this frame",
      });
    if (kind === "rendered_turn_started") {
      this.fallback.cancel();
      this.inputConfirmation.turnStarted();
    }
    if (kind === "blocking_prompt_shown" || (kind === "blocking_prompt_cleared" && workingVisible))
      this.fallback.cancel();
    const isRenderedEnd = kind === "rendered_turn_ended";
    const isHookEnd = kind === "hook_turn_ended";
    const isIdlePromptClearance = kind === "blocking_prompt_cleared" && !workingVisible;
    if (isRenderedEnd || isHookEnd || isIdlePromptClearance) {
      if (this.rolloutStarted) return this.deferEnd(kind, workingVisible, cause);
      return this.applyFallback(kind, workingVisible, cause);
    }
    return super.submitEvidence(kind, workingVisible, cause);
  }

  private scanSupersedesFrame(kind: "rendered_turn_started" | "rendered_turn_ended"): boolean {
    // A terminal repaint can precede the next regular transcript poll.
    const generation = this.boundaryGeneration;
    const previousTurnId = this.activeTurnId;
    this.scanTranscript();
    if (generation === this.boundaryGeneration) return false;
    const replacedTurn = previousTurnId !== undefined && previousTurnId !== this.activeTurnId;
    return !this.rolloutStarted || kind === "rendered_turn_started" || replacedTurn;
  }

  private deferEnd(
    kind: StatusEvidenceKind,
    workingVisible: boolean,
    cause?: string,
  ): StatusDecision {
    // A clearance may replace an earlier idle edge that could not clear the dialog.
    const expectedTurnId = this.activeTurnId;
    const renderedTurnId =
      kind === "rendered_turn_ended" ? expectedTurnId : this.fallback.renderedTurnId;
    const sameSubmission = this.stopCompletion.captureSubmissionGeneration();
    this.fallback.defer(renderedTurnId, () => {
      if (this.closing.signal.aborted) return;
      this.scanTranscript();
      if (this.activeTurnId === expectedTurnId && sameSubmission())
        this.observeTurnStatus(() => this.applyFallback(kind, workingVisible, cause));
    });
    return this.statusEngine.submit(kind, {
      holdReason: "awaiting the active Codex rollout end",
    });
  }

  private applyFallback(
    kind: StatusEvidenceKind,
    workingVisible: boolean,
    cause?: string,
  ): StatusDecision {
    const renderedTurnId = this.fallback.renderedTurnId;
    // Commit turn bookkeeping before ready observers can submit their next prompt.
    const superseded = this.inputConfirmation.awaitsSuccessor;
    if (this.status !== "blocked" || kind === "blocking_prompt_cleared")
      this.retireTurn(superseded);
    if (superseded)
      return this.statusEngine.submit(kind, { holdReason: "awaiting the newer prompt's turn" });
    return confirmDeferredRender(this, renderedTurnId, () =>
      super.submitEvidence(kind, workingVisible, cause),
    );
  }
}
