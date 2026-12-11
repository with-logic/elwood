/** Codex rollout turn boundaries and fallback to hook or rendered evidence (PRD §7A.3, C-CODEX-30). */
import type { StopScope } from "../../core/stop-input.ts";
import { createOnceWhileLiveReporter } from "../../core/warnings/session.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import type { CodexHookEvent, CodexHookEventFor } from "../hooks/index.ts";
import { matchesOnlyCodexTurnDialogs } from "../screen-table.ts";
import { type CodexRolloutBoundary, rolloutBoundaryPhase } from "../transcript/turn-end.ts";
import type { CodexInputConfirmation } from "./input-confirmation.ts";
import { CodexRolloutOrder } from "./rollout-order.ts";
import { CodexTurnFallback, confirmDeferredRender } from "./turn-fallback.ts";
import type { CodexEventMap } from "./types.ts";
import { codexTurnObserverFailedWarning } from "./warnings.ts";

type HookTurn = Pick<CodexHookEventFor<"Stop">, "session_id" | "turn_id">;

export abstract class CodexTurnSession extends AgentSessionBase {
  protected abstract readonly emitter: Pick<TypedEmitter<CodexEventMap>, "observeErrors">;
  abstract readonly inputConfirmation: Pick<
    CodexInputConfirmation,
    "turnStarted" | "turnEnded" | "awaitsSuccessor" | "confirmStopRender"
  >;
  abstract readonly scanTranscript: () => void;
  private stopOwner: { turnId: string; unchanged: () => boolean } | undefined;
  // Queue admission can precede startup readiness. Only a physical Enter owns the next turn.
  private submissionGenerationUnchanged = this.stopCompletion.captureSubmissionGeneration();
  private readonly order = new CodexRolloutOrder();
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
    this.order.retire();
    if (!preserveSubmission)
      this.submissionGenerationUnchanged = this.stopCompletion.captureSubmissionGeneration();
    this.inputConfirmation.turnEnded();
  }

  observeSubmitHook({
    session_id: nativeSessionId,
    turn_id: turnId,
    prompt,
  }: CodexHookEventFor<"UserPromptSubmit">): void {
    if (this.isForeignSession(nativeSessionId) || turnId === this.order.endedTurnId) return;
    if (this.order.activeTurnId !== turnId) {
      this.order.observeSubmit(turnId);
      this.fallback.cancel();
    }
    this.inputConfirmation.turnStarted({ turnId, source: "hook", prompt });
  }

  private isForeignSession(nativeSessionId: string): boolean {
    const persistedNativeSessionId = this.record.codex.resumeId;
    return persistedNativeSessionId !== undefined && nativeSessionId !== persistedNativeSessionId;
  }

  /** Only a Stop for this session's current turn can hand its next rendered edge to a prompt. */
  stopInputScope(event: CodexHookEvent): StopScope {
    const scope = { hookName: event.hook_event_name, session: this };
    if (event.hook_event_name !== "Stop") return scope;
    const { session_id, turn_id } = event;
    return {
      ...scope,
      ownsRenderedInput: () =>
        !this.isForeignSession(session_id) && this.order.acceptsStopTurn(turn_id),
    };
  }

  /** The matching rollout end inherits its unblocked Stop's physical submission guard. */
  retainStopOwner(hook: HookTurn, unchanged: () => boolean): void {
    if (!this.isForeignSession(hook.session_id))
      this.stopOwner = { turnId: hook.turn_id, unchanged };
  }

  observeStopHook({ session_id: nativeSessionId, turn_id: turnId }: HookTurn): void {
    if (this.isForeignSession(nativeSessionId)) return;
    if (this.order.endedTurnId === turnId) return;
    if (this.order.activeTurnId && this.order.activeTurnId !== turnId) {
      // Hook-only Stop readiness is safe until a newer physical Enter owns the next turn.
      if (!(this.order.hasSeenBoundary || this.inputConfirmation.awaitsSuccessor))
        super.submitEvidence("hook_turn_ended");
      return;
    }
    this.submitEvidence("hook_turn_ended");
  }

  observeRolloutBoundary(boundary: CodexRolloutBoundary, rules: readonly string[]): void {
    const { type, turnId } = boundary;
    if (this.closing.signal.aborted || this.order.endedTurnId === turnId) return;
    if (!this.order.observeBoundary(boundary)) return;
    if (rolloutBoundaryPhase[type] === "start") {
      this.fallback.cancel();
      this.inputConfirmation.turnStarted({ turnId, source: "rollout" });
      this.submitEvidence("rollout_turn_started", false, type);
      return;
    }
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
    if (
      kind === "initial_ready" &&
      (!this.submissionGenerationUnchanged() || this.order.activeTurnId)
    )
      return this.statusEngine.submit(kind, { holdReason: "Codex already has a submitted turn" });
    if (
      (kind === "rendered_turn_started" || kind === "rendered_turn_ended") &&
      this.order.scanSupersedesFrame(kind, this.scanTranscript)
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
    if (isIdlePromptClearance && this.order.awaitingFreshWorking)
      return this.statusEngine.submit(kind, { holdReason: "awaiting the accepted Codex turn" });
    if (isRenderedEnd || isHookEnd || isIdlePromptClearance) {
      if (this.order.rolloutStarted) return this.deferEnd(kind, workingVisible, cause);
      return this.applyFallback(kind, workingVisible, cause);
    }
    return super.submitEvidence(kind, workingVisible, cause);
  }

  private deferEnd(
    kind: StatusEvidenceKind,
    workingVisible: boolean,
    cause?: string,
  ): StatusDecision {
    // A clearance may replace an earlier idle edge that could not clear the dialog.
    const expectedTurnId = this.order.activeTurnId;
    const renderedTurnId =
      kind === "rendered_turn_ended" ? expectedTurnId : this.fallback.renderedTurnId;
    const sameSubmission = this.stopCompletion.captureSubmissionGeneration();
    this.fallback.defer(renderedTurnId, () => {
      if (this.closing.signal.aborted) return;
      this.scanTranscript();
      if (this.order.activeTurnId === expectedTurnId && sameSubmission())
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
    if (kind === "rendered_turn_ended" && !this.order.rolloutStarted)
      this.inputConfirmation.confirmStopRender();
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
