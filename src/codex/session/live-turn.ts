/** Reconcile live Codex turn boundaries before releasing queued input (PRD §7A.3). */
import { confirmNativeBoundary } from "../../core/simple/native-boundary.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";
import type { CodexRolloutBoundary } from "../transcript/turn-end.ts";
import { CodexPromptSession } from "./prompt-session.ts";

const fallbackGraceMs = 750;
const fallbackRetryMs = 250;
const recentTurnLimit = 64;

type LiveTurn = {
  readonly id: string;
  readonly recordedStart: boolean;
  readonly ownsSubmission: () => boolean;
};

type LiveEnd = Extract<CodexRolloutBoundary, { phase: "end" }>;

type Fallback = {
  readonly kind: "hook_turn_ended" | "rendered_turn_ended";
  readonly cause: string | undefined;
  checking: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

export abstract class CodexLiveTurnSession extends CodexPromptSession {
  abstract readonly scanTranscript: () => void;
  private turn: LiveTurn | undefined;
  private readonly retiredTurnIds: string[] = [];
  private pendingEnd: LiveEnd | undefined;
  private fallback: Fallback | undefined;
  private sawRecordedStart = false;

  private replaceTurn(turn?: LiveTurn): void {
    const previous = this.turn;
    if (previous && previous.id !== turn?.id) {
      this.retiredTurnIds.push(previous.id);
      if (this.retiredTurnIds.length > recentTurnLimit) this.retiredTurnIds.shift();
    }
    this.turn = turn;
    this.pendingEnd = undefined;
    this.cancelFallback();
  }

  observePromptSubmit(event: CodexHookEventFor<"UserPromptSubmit">): void {
    if (
      !this.acceptsRolloutSession(event.session_id) ||
      this.retiredTurnIds.includes(event.turn_id)
    )
      return;
    if (this.everReady && this.turn?.id !== event.turn_id) {
      this.replaceTurn({
        id: event.turn_id,
        recordedStart: false,
        ownsSubmission: this.stopCompletion.captureSubmissionGeneration(),
      });
    }
    this.inputConfirmation.observeSubmit(event.turn_id, event.prompt);
  }

  override observeVerifiedRootStart(turnId: string): void {
    if (!this.everReady) {
      super.observeVerifiedRootStart(turnId);
      return;
    }
    const current = this.turn;
    if (this.closing.signal.aborted || this.retiredTurnIds.includes(turnId)) return;
    // A submit hook for B can arrive before the reader delivers A's start.
    const waitingForStart = current && !current.recordedStart && !this.pendingEnd;
    if (waitingForStart && current.id !== turnId && current.ownsSubmission()) {
      this.inputConfirmation.observeVerifiedRootStart(turnId);
      return;
    }
    if (current?.id === turnId && current.recordedStart) return;
    this.sawRecordedStart = true;
    this.replaceTurn({
      id: turnId,
      recordedStart: true,
      ownsSubmission: this.stopCompletion.captureSubmissionGeneration(),
    });
    super.observeVerifiedRootStart(turnId);
    super.submitEvidence("rollout_turn_started", false, "task_started");
  }

  observeLiveRolloutEnd(end: LiveEnd): void {
    if (!this.everReady || this.closing.signal.aborted || this.turn?.id !== end.turnId) return;
    this.pendingEnd = end;
  }

  settleLiveRollout(caughtUp: () => boolean): void {
    const turn = this.turn;
    if (!turn?.ownsSubmission() || this.queuedInputBlocked()) return;
    const end = this.pendingEnd;
    const completion = end
      ? { kind: "rollout_turn_ended" as const, cause: end.type }
      : this.fallback?.checking
        ? this.fallback
        : undefined;
    if (!(completion && caughtUp())) return;
    const publishRendered = this.fallback?.kind === "rendered_turn_ended";
    this.replaceTurn();
    try {
      super.submitEvidence(completion.kind, false, completion.cause);
    } finally {
      // The original frame was consumed while the turn still held running.
      if (publishRendered && this.status === "ready" && turn.ownsSubmission())
        confirmNativeBoundary(this, { kind: "rendered", turnId: turn.id });
    }
  }

  acceptsLiveStop(event: CodexHookEventFor<"Stop">): boolean {
    if (!this.sawRecordedStart) return true;
    if (
      !this.acceptsRolloutSession(event.session_id) ||
      this.retiredTurnIds.includes(event.turn_id)
    )
      return false;
    return this.turn === undefined || this.turn.id === event.turn_id;
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible = false,
    cause?: string,
  ): StatusDecision {
    if (!this.everReady) return super.submitEvidence(kind, workingVisible, cause);
    if (kind === "rollout_turn_ended" && this.pendingEnd)
      return this.holdEnding(kind, "the rollout scan has not settled");
    if (
      kind === "caller_submitted" ||
      kind === "rendered_turn_started" ||
      kind === "blocking_prompt_shown" ||
      (kind === "blocking_prompt_cleared" && workingVisible)
    )
      this.cancelFallback();
    if (kind !== "rendered_turn_ended" && kind !== "hook_turn_ended")
      return super.submitEvidence(kind, workingVisible, cause);

    if (this.pendingEnd) return this.holdEnding(kind, "the rollout scan has not settled");
    if (this.turn?.recordedStart && !this.closing.signal.aborted) {
      if (!this.fallback) {
        const fallback: Fallback = { kind, cause, checking: false };
        this.fallback = fallback;
        this.scheduleFallback(fallback, fallbackGraceMs);
      }
      return this.holdEnding(kind, "waiting for the active Codex rollout end");
    }
    if (this.turn && !this.queuedInputBlocked()) this.replaceTurn();
    return super.submitEvidence(kind, workingVisible, cause);
  }

  private holdEnding(
    kind: Fallback["kind"] | "rollout_turn_ended",
    holdReason: string,
  ): StatusDecision {
    return this.statusEngine.submit(kind, { holdReason });
  }

  private cancelFallback(): void {
    clearTimeout(this.fallback?.timer);
    this.fallback = undefined;
  }

  private scheduleFallback(fallback: Fallback, delay: number): void {
    fallback.timer = outsideStopInput(() =>
      setTimeout(() => {
        if (this.closing.signal.aborted || !this.turn?.ownsSubmission()) {
          this.cancelFallback();
          return;
        }
        fallback.checking = true;
        try {
          this.scanTranscript();
        } catch {
          // A transient scan failure supplies no ending evidence. Keep the current owner.
        } finally {
          fallback.checking = false;
          if (this.fallback === fallback) this.scheduleFallback(fallback, fallbackRetryMs);
        }
      }, delay),
    );
    fallback.timer.unref();
  }
}
