/** Codex rollout turn boundaries and fallback to hook or rendered evidence (PRD §7A.3, C-CODEX-30). */
import { runContained } from "../../core/contained.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import { createOnceWhileLiveReporter } from "../../core/warnings/session.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import type { CodexRolloutBoundary } from "../transcript/turn-end.ts";
import type { CodexEventMap } from "./types.ts";

// Codex returns from the Stop hook before it writes task_complete. Allow three reader ticks.
const fallbackDelayMs = 750;
const turnDialogs = new Set(["codex-approval-dialog", "codex-native-question"]);

export abstract class CodexTurnSession extends AgentSessionBase {
  protected abstract readonly emitter: Pick<TypedEmitter<CodexEventMap>, "observeErrors">;
  abstract readonly inputConfirmation: { turnStarted(source?: "rollout"): void; turnEnded(): void };
  abstract readonly scanTranscript: () => void;
  private activeTurn: string | undefined;
  private endedTurn: string | undefined;
  private stopOwner: { id: string; unchanged: () => boolean } | undefined;
  private rolloutStarted = false;
  private boundaryGeneration = 0;
  private callerPending = false;
  private fallback: ReturnType<typeof setTimeout> | undefined;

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

  private cancelFallback(): void {
    clearTimeout(this.fallback);
    this.fallback = undefined;
  }

  private retireTurn(): void {
    this.cancelFallback();
    this.endedTurn = this.activeTurn ?? this.endedTurn;
    this.activeTurn = undefined;
    this.rolloutStarted = false;
    this.callerPending = false;
    this.inputConfirmation.turnEnded();
  }

  observeSubmitHook(sessionId: string, id: string): void {
    if (this.otherSession(sessionId) || id === this.endedTurn) return;
    if (this.activeTurn !== id) {
      this.cancelFallback();
      this.rolloutStarted = false;
      this.activeTurn = id;
    }
    this.inputConfirmation.turnStarted();
  }

  private otherSession(id: string): boolean {
    const native = this.record.codex.resumeId;
    return native !== undefined && id !== native;
  }

  /** The matching rollout end inherits its unblocked Stop's physical submission guard. */
  retainStopOwner(sessionId: string, id: string, unchanged: () => boolean): void {
    if (!this.otherSession(sessionId)) this.stopOwner = { id, unchanged };
  }

  observeStopHook(sessionId: string, id: string): void {
    if (this.otherSession(sessionId)) return;
    if (this.endedTurn === id || (this.activeTurn && this.activeTurn !== id)) return;
    this.submitEvidence("hook_turn_ended");
  }

  observeRolloutBoundary(boundary: CodexRolloutBoundary, rules: readonly string[]): void {
    const { type, turnId } = boundary;
    if (this.closing.signal.aborted || this.endedTurn === turnId) return;
    if (type === "task_started") {
      this.boundaryGeneration++;
      this.cancelFallback();
      this.activeTurn = turnId;
      this.rolloutStarted = true;
      this.inputConfirmation.turnStarted("rollout");
      this.submitEvidence("rollout_turn_started", false, type);
      return;
    }
    if (turnId !== this.activeTurn) return;
    this.boundaryGeneration++;
    const superseded = this.stopOwner?.id === turnId && !this.stopOwner.unchanged();
    this.retireTurn();
    if (superseded) {
      this.callerPending = true;
      return;
    }
    if (this.status === "blocked") {
      if (this.inputBlocking && !(rules.length && rules.every((id) => turnDialogs.has(id)))) return;
      // The native end retires this turn's input hold. Startup and automation
      // holds are checked independently by the lifecycle engine.
      this.inputBlocking = false;
    }
    this.submitEvidence("rollout_turn_ended", false, type);
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible = false,
    cause?: string,
  ): StatusDecision {
    if (kind === "rollout_turn_started" || kind === "rollout_turn_ended")
      return this.observeTurnStatus(() => super.submitEvidence(kind, workingVisible, cause));
    if (kind === "caller_submitted") {
      this.cancelFallback();
      this.callerPending = true;
    }
    if (kind === "initial_ready" && (this.callerPending || this.activeTurn))
      return this.statusEngine.submit(kind, { holdReason: "Codex already has a submitted turn" });
    if (kind === "rendered_turn_started" || kind === "rendered_turn_ended") {
      // A terminal repaint can precede the next regular transcript poll.
      const generation = this.boundaryGeneration;
      const expected = this.activeTurn;
      this.scanTranscript();
      if (
        generation !== this.boundaryGeneration &&
        (!this.rolloutStarted ||
          kind === "rendered_turn_started" ||
          (expected !== undefined && expected !== this.activeTurn))
      )
        return this.statusEngine.submit(kind, {
          holdReason: "a committed rollout boundary supersedes this frame",
        });
    }
    if (kind === "rendered_turn_started") {
      this.cancelFallback();
      this.inputConfirmation.turnStarted();
    }
    if (kind === "blocking_prompt_shown" || (kind === "blocking_prompt_cleared" && workingVisible))
      this.cancelFallback();
    if (
      kind === "rendered_turn_ended" ||
      kind === "hook_turn_ended" ||
      (kind === "blocking_prompt_cleared" && !workingVisible)
    ) {
      if (this.rolloutStarted) {
        // A clearance may replace an earlier idle edge that could not clear the dialog.
        this.cancelFallback();
        const expected = this.activeTurn;
        const sameSubmission = this.stopCompletion.captureSubmissionGeneration();
        this.fallback = outsideStopInput(() =>
          setTimeout(() => {
            this.fallback = undefined;
            if (this.closing.signal.aborted) return;
            runContained(() => {
              this.scanTranscript();
              if (this.activeTurn === expected && sameSubmission())
                this.observeTurnStatus(() => this.applyFallback(kind, workingVisible, cause));
            });
          }, fallbackDelayMs),
        );
        this.fallback.unref();
        return this.statusEngine.submit(kind, {
          holdReason: "awaiting the active Codex rollout end",
        });
      }
      return this.applyFallback(kind, workingVisible, cause);
    }
    return super.submitEvidence(kind, workingVisible, cause);
  }

  private applyFallback(
    kind: StatusEvidenceKind,
    workingVisible: boolean,
    cause?: string,
  ): StatusDecision {
    // Commit turn bookkeeping before ready observers can submit their next prompt.
    if (this.status !== "blocked" || kind === "blocking_prompt_cleared") this.retireTurn();
    return super.submitEvidence(kind, workingVisible, cause);
  }
}
