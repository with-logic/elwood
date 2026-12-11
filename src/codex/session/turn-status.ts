/** Codex rollout turn boundaries and fallback to hook or rendered evidence (PRD §7A.3, C-CODEX-30). */
import { createOnceWhileLiveReporter } from "../../core/warnings/session.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";
import { matchesOnlyCodexTurnDialogs } from "../screen-table.ts";
import type { CodexRolloutBoundary } from "../transcript/turn-end.ts";
import type { CodexInputConfirmation } from "./input-confirmation.ts";
import { CodexTurnFallback, confirmDeferredRender } from "./turn-fallback.ts";
import type { CodexEventMap } from "./types.ts";

type HookTurn = Pick<CodexHookEventFor<"Stop">, "session_id" | "turn_id">;

export abstract class CodexTurnSession extends AgentSessionBase {
  protected abstract readonly emitter: Pick<TypedEmitter<CodexEventMap>, "observeErrors">;
  abstract readonly inputConfirmation: Pick<CodexInputConfirmation, "turnStarted" | "turnEnded">;
  abstract readonly scanTranscript: () => void;
  private activeTurn: string | undefined;
  private endedTurn: string | undefined;
  private stopOwner: { turnId: string; unchanged: () => boolean } | undefined;
  private rolloutStarted = false;
  private boundaryGeneration = 0;
  // Queue admission can precede startup readiness. Only a physical Enter owns the next turn.
  private noCallerSubmission = this.stopCompletion.captureSubmissionGeneration();
  private readonly fallback = new CodexTurnFallback();

  private readonly reportTurnObserverFailure = createOnceWhileLiveReporter(
    { emitWarnings: (warnings) => this.emitWarnings(warnings) },
    () => !this.closing.signal.aborted,
    () => ({
      elwoodSessionId: this.elwoodSessionId,
      agent: "codex",
      source: "lifecycle",
      code: "codex_turn_observer_failed",
      severity: "warning",
      message: "A Codex turn status notification failed.",
      raw: "codex_turn_observer_failed",
    }),
  );

  private observeTurnStatus<T>(apply: () => T): T {
    return this.emitter.observeErrors(this.reportTurnObserverFailure, apply, true);
  }

  private retireTurn(preserveSubmission = false): void {
    this.fallback.cancel();
    this.endedTurn = this.activeTurn ?? this.endedTurn;
    this.activeTurn = undefined;
    this.rolloutStarted = false;
    if (!preserveSubmission)
      this.noCallerSubmission = this.stopCompletion.captureSubmissionGeneration();
    this.inputConfirmation.turnEnded();
  }

  observeSubmitHook({
    session_id: nativeSessionId,
    turn_id: turnId,
    prompt,
  }: CodexHookEventFor<"UserPromptSubmit">): void {
    if (this.isForeignSession(nativeSessionId) || turnId === this.endedTurn) return;
    if (this.activeTurn !== turnId) {
      this.fallback.cancel();
      this.rolloutStarted = false;
      this.activeTurn = turnId;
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
    if (this.endedTurn === turnId) return;
    if (this.activeTurn && this.activeTurn !== turnId) {
      // Hook-only sessions still expose Stop readiness. The mismatched Stop
      // cannot retire the current submission or a turn confirmed by the rollout.
      if (!this.rolloutStarted) super.submitEvidence("hook_turn_ended");
      return;
    }
    this.submitEvidence("hook_turn_ended");
  }

  observeRolloutBoundary(boundary: CodexRolloutBoundary, rules: readonly string[]): void {
    const { type, turnId } = boundary;
    if (this.closing.signal.aborted || this.endedTurn === turnId) return;
    if (type === "task_started") {
      this.boundaryGeneration++;
      this.fallback.cancel();
      this.activeTurn = turnId;
      this.rolloutStarted = true;
      this.inputConfirmation.turnStarted({ turnId, source: "rollout" });
      this.submitEvidence("rollout_turn_started", false, type);
      return;
    }
    if (turnId !== this.activeTurn) return;
    this.boundaryGeneration++;
    const superseded = this.stopOwner?.turnId === turnId && !this.stopOwner.unchanged();
    const rendered = this.fallback.renderedTurn;
    this.retireTurn(superseded);
    if (superseded) return;
    if (this.status === "blocked") {
      if (this.inputBlocking && !matchesOnlyCodexTurnDialogs(rules)) return;
      // The native end retires this turn's input hold. Startup and automation
      // holds are checked independently by the lifecycle engine.
      this.inputBlocking = false;
    }
    confirmDeferredRender(this, rendered, () =>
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
    if (kind === "initial_ready" && (!this.noCallerSubmission() || this.activeTurn))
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
    if (
      kind === "rendered_turn_ended" ||
      kind === "hook_turn_ended" ||
      (kind === "blocking_prompt_cleared" && !workingVisible)
    ) {
      if (this.rolloutStarted) return this.deferEnd(kind, workingVisible, cause);
      return this.applyFallback(kind, workingVisible, cause);
    }
    return super.submitEvidence(kind, workingVisible, cause);
  }

  private scanSupersedesFrame(kind: "rendered_turn_started" | "rendered_turn_ended"): boolean {
    // A terminal repaint can precede the next regular transcript poll.
    const generation = this.boundaryGeneration;
    const previousTurn = this.activeTurn;
    this.scanTranscript();
    if (generation === this.boundaryGeneration) return false;
    const replacedTurn = previousTurn !== undefined && previousTurn !== this.activeTurn;
    return !this.rolloutStarted || kind === "rendered_turn_started" || replacedTurn;
  }

  private deferEnd(
    kind: StatusEvidenceKind,
    workingVisible: boolean,
    cause?: string,
  ): StatusDecision {
    // A clearance may replace an earlier idle edge that could not clear the dialog.
    const expected = this.activeTurn;
    const rendered = kind === "rendered_turn_ended" ? expected : this.fallback.renderedTurn;
    const sameSubmission = this.stopCompletion.captureSubmissionGeneration();
    this.fallback.defer(rendered, () => {
      if (this.closing.signal.aborted) return;
      this.scanTranscript();
      if (this.activeTurn === expected && sameSubmission())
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
    const rendered = this.fallback.renderedTurn;
    // Commit turn bookkeeping before ready observers can submit their next prompt.
    if (this.status !== "blocked" || kind === "blocking_prompt_cleared") this.retireTurn();
    return confirmDeferredRender(this, rendered, () =>
      super.submitEvidence(kind, workingVisible, cause),
    );
  }
}
