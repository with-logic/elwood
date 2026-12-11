/** Resolve post-ready Codex status from verified native boundaries and fallback evidence (§7A.3). */
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";
import { matchesOnlyCodexTurnDialogs } from "../screen-table.ts";
import { type CodexRolloutBoundary, rolloutBoundaryPhase } from "../transcript/turn-end.ts";
import { CodexPromptSession } from "./prompt-session.ts";
import { CodexRolloutOrder } from "./rollout-order.ts";
import { CodexTurnFallback, confirmDeferredRender } from "./turn-fallback.ts";

export type CodexTurnObservers = {
  readonly deliver: (work: () => void) => void;
  readonly blockingRuleIds: () => readonly string[] | undefined;
};

export abstract class CodexTurnSession extends CodexPromptSession {
  protected abstract readonly turnObservers: CodexTurnObservers;
  abstract readonly scanTranscript: () => void;
  protected abstract readonly pollTranscript: () => void;
  abstract acceptsRolloutSession(nativeSessionId: string): boolean;
  private pendingEnd:
    | { type: CodexRolloutBoundary["type"]; renderedTurnId: string | undefined }
    | undefined;
  private readonly order = new CodexRolloutOrder();
  private sawVerifiedBoundary = false;
  private readonly fallback = new CodexTurnFallback();
  observePromptSubmit(event: CodexHookEventFor<"UserPromptSubmit">): void {
    if (!this.acceptsRolloutSession(event.session_id) || this.order.hasRetired(event.turn_id))
      return;
    this.inputConfirmation.observeSubmit(event.turn_id, event.prompt);
    if (this.everReady && this.order.activeTurnId !== event.turn_id) {
      this.pendingEnd = undefined;
      this.order.observeSubmit(event.turn_id);
      this.fallback.cancel();
    }
  }

  acceptsStopStatus(event: CodexHookEventFor<"Stop">): boolean {
    return (
      !this.sawVerifiedBoundary ||
      (this.acceptsRolloutSession(event.session_id) && this.order.acceptsStopTurn(event.turn_id))
    );
  }

  observeRolloutBoundary({ type, turnId }: CodexRolloutBoundary): void {
    if (!this.everReady || this.closing.signal.aborted) return;
    if (this.order.hasRetired(turnId) || !this.order.observeBoundary({ type, turnId })) return;
    this.sawVerifiedBoundary = true;
    if (rolloutBoundaryPhase[type] === "start") {
      this.pendingEnd = undefined;
      this.fallback.cancel();
      super.submitEvidence("rollout_turn_started", false, type);
      return;
    }
    this.pendingEnd = { type, renderedTurnId: this.fallback.renderedTurnId };
    this.retireTurn();
    this.inputConfirmation.turnEnded();
  }

  settleRolloutEnd(caughtUp: () => boolean): void {
    if (!this.pendingEnd || this.closing.signal.aborted || !caughtUp()) return;
    const { type, renderedTurnId } = this.pendingEnd;
    const clearsTurnDialog = this.status === "blocked";
    if (clearsTurnDialog) {
      const rules = this.turnObservers.blockingRuleIds();
      if (rules === undefined) return; // A later caught-up poll can retry on a settled frame.
      if (this.inputBlocking && !matchesOnlyCodexTurnDialogs(rules)) {
        this.pendingEnd = undefined; // This end cannot clear a separate human gate.
        return;
      }
      this.inputBlocking = false;
    }
    this.pendingEnd = undefined;
    confirmDeferredRender(this, renderedTurnId, () =>
      this.statusEngine.submit("rollout_turn_ended", {
        cause: type,
        clearsTurnDialog,
        // This path already requires first readiness and an open session. Startup automation can still hold input.
        inputBlocked: this.automationInputBlocking,
      }),
    );
  }

  private retireTurn(): void {
    this.fallback.cancel();
    this.order.retire();
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible?: boolean,
    cause?: string,
  ): StatusDecision {
    if (!this.everReady) return super.submitEvidence(kind, workingVisible, cause);
    const renderedStart = kind === "rendered_turn_started";
    const renderedEnd = kind === "rendered_turn_ended";
    if ((renderedStart || renderedEnd) && this.order.scanSupersedesFrame(kind, this.scanTranscript))
      return this.statusEngine.submit(kind, {
        holdReason: "a committed rollout boundary supersedes this frame",
      });
    const freshWork = renderedStart || kind === "caller_submitted";
    const dialogBlocks =
      kind === "blocking_prompt_shown" || (kind === "blocking_prompt_cleared" && workingVisible);
    if (freshWork || dialogBlocks) this.fallback.cancel();
    const idleClearance = kind === "blocking_prompt_cleared" && !workingVisible;
    if (idleClearance && this.order.awaitingFreshWorking)
      return this.statusEngine.submit(kind, { holdReason: "awaiting the accepted Codex turn" });
    if (renderedEnd || kind === "hook_turn_ended" || idleClearance) {
      if (this.pendingEnd || this.order.activeTurnStartRecorded) return this.deferEnd(kind, cause);
      if (this.status !== "blocked" || idleClearance) this.retireTurn();
    }
    return super.submitEvidence(kind, workingVisible, cause);
  }

  private deferEnd(kind: StatusEvidenceKind, cause?: string): StatusDecision {
    if (this.pendingEnd)
      return this.statusEngine.submit(kind, {
        holdReason: "awaiting unread Codex rollout records",
      });
    const turnId = this.order.activeTurnId;
    const sameSubmission = this.stopCompletion.captureSubmissionGeneration();
    const renderedTurnId = kind === "rendered_turn_ended" ? turnId : this.fallback.renderedTurnId;
    this.fallback.defer(renderedTurnId, () => {
      if (this.closing.signal.aborted) return;
      this.pollTranscript();
      if (this.order.activeTurnId !== turnId || !sameSubmission()) return;
      if (this.status !== "blocked" || kind === "blocking_prompt_cleared") this.retireTurn();
      this.turnObservers.deliver(() =>
        confirmDeferredRender(this, renderedTurnId, () => super.submitEvidence(kind, false, cause)),
      );
    });
    return this.statusEngine.submit(kind, { holdReason: "awaiting the active Codex rollout end" });
  }
}
