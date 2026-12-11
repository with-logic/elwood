/** Bind Codex prompt delivery and queue readiness to the physical submission that owns each turn (§5.7). */
import { hookObservationBoundary } from "../../core/hook-observation.ts";
import { isTrackableNativeTurnId } from "../../core/input/native-turn-id.ts";
import { confirmNativeBoundary } from "../../core/simple/native-boundary.ts";
import { recordNativeTurn } from "../../core/simple/submission-context.ts";
import { type StopScope, withStopInputNotification } from "../../core/stop-input.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import type { CodexHookEvent, CodexHookEventFor } from "../hooks/index.ts";
import { CodexInputConfirmation } from "./input-confirmation.ts";
import { CodexSubmissionOrder } from "./submission-order.ts";
import type { CodexEventMap } from "./types.ts";

const finishSources = {
  rendered_turn_ended: "rendered",
  hook_turn_ended: "hook",
  blocking_prompt_cleared: "clearance",
} as const;

export abstract class CodexPromptSession extends AgentSessionBase {
  protected abstract readonly emitter: TypedEmitter<CodexEventMap>;
  abstract override emitWarnings(warnings: readonly ElwoodWarningEvent[]): void;
  readonly submissionOrder = new CodexSubmissionOrder();
  readonly inputConfirmation = new CodexInputConfirmation(this, this.submissionOrder);

  abstract acceptsRolloutSession(nativeSessionId: string): boolean;

  observePromptSubmit(event: CodexHookEventFor<"UserPromptSubmit">): void {
    if (
      this.acceptsRolloutSession(event.session_id) &&
      isTrackableNativeTurnId(event.turn_id) &&
      this.inputConfirmation.observeSubmit({ turnId: event.turn_id, prompt: event.prompt })
    )
      recordNativeTurn(this, event.turn_id);
  }

  observeVerifiedRootStart(rootTurnId: string): void {
    if (!isTrackableNativeTurnId(rootTurnId)) return;
    if (this.submissionOrder.observeVerifiedStart(rootTurnId))
      this.inputConfirmation.observeVerifiedRootStart(rootTurnId);
  }

  promptStopScope(event: CodexHookEvent): StopScope {
    const scope = { hookName: event.hook_event_name, session: this };
    if (event.hook_event_name !== "Stop") return scope;
    const ownerGeneration = this.submissionOrder.reusedTurnIdGeneration;
    const isCurrent = this.stopCompletion.captureSubmissionGeneration();
    return {
      ...scope,
      isCapturedStopTurnCurrent: () =>
        isCurrent() &&
        this.submissionOrder.reusedTurnIdGeneration === ownerGeneration &&
        this.acceptsRolloutSession(event.session_id) &&
        this.submissionOrder.ownsStop(event.turn_id),
    };
  }

  observePromptStop(event: CodexHookEventFor<"Stop">): void {
    if (!this.acceptsRolloutSession(event.session_id)) return;
    // A previous turn can still settle its own ergonomic send while a successor owns the queue.
    confirmNativeBoundary(this, {
      kind: "stop",
      turnId: event.turn_id,
      signal: event.last_assistant_message ?? "",
    });
    if (!isTrackableNativeTurnId(event.turn_id)) return;
    if (!this.submissionOrder.deferPredecessorStop(event.turn_id, this.finishDeferredStop))
      this.finishIdentifiedStop(event.turn_id);
  }

  // The original hook has returned. Contain lifecycle observers at this later notification too.
  private readonly finishDeferredStop = (turnId: string): void => {
    withStopInputNotification({ hookName: "Stop", session: this }, () => {
      const observation = hookObservationBoundary(this.emitter, this.elwoodSessionId, "codex");
      observation.run("lifecycle", () => this.finishIdentifiedStop(turnId));
      observation.report();
    });
  };

  private finishIdentifiedStop(turnId: string): void {
    if (this.submissionOrder.acceptsStop(turnId))
      this.finishPromptTurn("hook_turn_ended", { turnId });
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible = false,
    cause?: string,
  ): StatusDecision {
    const cleared = kind === "blocking_prompt_cleared" && this.status === "blocked";
    // A startup gate can clear onto a boot spinner before the first prompt is writable.
    if (kind === "rendered_turn_started" || (cleared && workingVisible && this.everReady)) {
      this.submissionOrder.observeWorking();
      this.inputConfirmation.observeWorking();
    }
    if (
      kind === "hook_turn_ended" ||
      kind === "rendered_turn_ended" ||
      (cleared && !workingVisible)
    )
      return this.finishPromptTurn(kind, { workingVisible, cause });
    return super.submitEvidence(kind, workingVisible, cause);
  }

  private finishPromptTurn(
    kind: keyof typeof finishSources,
    {
      workingVisible = false,
      cause,
      turnId,
    }: {
      workingVisible?: boolean;
      cause?: string | undefined;
      turnId?: string;
    },
  ): StatusDecision {
    const cleared = kind === "blocking_prompt_cleared";
    if (cleared || this.status !== "blocked") {
      const canRelease = this.submissionOrder.finishTurn(finishSources[kind], turnId);
      // Retiring A's frame must not erase B's already accepted native identity.
      if (canRelease || this.submissionOrder.awaitsSuccessor) this.inputConfirmation.turnEnded();
      if (!canRelease) {
        const holdReason = "awaiting the newer Codex prompt's turn";
        if (cleared) return super.submitEvidence(kind, true, holdReason);
        return this.statusEngine.submit(kind, { holdReason });
      }
    }
    return super.submitEvidence(kind, workingVisible, cause);
  }
}
