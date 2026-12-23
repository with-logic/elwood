/**
 * Holds a Claude `Stop` while guidance is still queued behind the turn it ends (PRD §6.5,
 * C-HOOK-24). The held `hook_turn_ended` is an ignored status decision, and so is Claude's idle
 * composer while guidance is still being screened or unheard; each names what it waits on. The
 * next `Stop`, the idle composer once nothing is undecided, guidance that is all blocked or
 * unheard, or the hang limit ends the turn. The last two name their cause on the decision that
 * marks the session ready, unless a prompt has blocked it, and the hang limit also reports
 * `queued_turn_unconfirmed`.
 * An accepted successor retires the hold without making the session ready.
 */
import { runContained } from "../../../core/contained.ts";
import { queuedTurnUnconfirmedWarning } from "../../../core/warnings/queued-turn.ts";
import { composerHoldsInput } from "../../../runtime/session/session-input.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../../runtime/status-evidence.ts";
import { renderIsSettled } from "../../../terminal/cursor.ts";
import type { ClaudeHookEvent } from "../../hooks/index.ts";
import type { ClaudeHookEventName } from "../../hooks/names.ts";
import { claudePromptId } from "../../hooks/prompt-id.ts";
import { claudePromptStopBoundary } from "../prompt-activity.ts";
import type { ClaudeRenderedEnd } from "../rendered-end.ts";
import { ClaudeTurnEndSession } from "../turn-end-hold.ts";
import {
  type ClaudeGuidanceLedger,
  type GuidanceHold,
  type GuidanceRelease,
  openGuidanceLedger,
} from "./ledger.ts";

/** Why a hold ignores evidence that would mark the session ready. */
const holdReasons: Readonly<Record<GuidanceHold, string>> = {
  queued: "Claude runs the guidance queued at this Stop as a new turn",
  screening: "a UserPromptSubmit handler is still screening guidance",
  unheard: "input written into the turn has not fired its UserPromptSubmit",
};
/** What ended a hold that neither the next `Stop` nor Claude's idle composer ended. */
const releaseReasons: Readonly<Record<GuidanceRelease, string>> = {
  blocked: "the guidance held at the Stop was blocked",
  unheard: "input written into the turn never fired its UserPromptSubmit",
  hung: "no queued turn ended within the hang limit",
};
/** Hooks after which Claude makes its next model request, delivering allowed guidance. */
const toolEnds: ReadonlySet<ClaudeHookEventName> = new Set<ClaudeHookEventName>([
  "PostToolUse",
  "PostToolUseFailure",
  "PostToolBatch",
]);

export abstract class ClaudeGuidanceSession extends ClaudeTurnEndSession {
  private ledger: ClaudeGuidanceLedger | undefined;
  private interruptOwner = Symbol();
  /** A finished screen waits here for the turn's own end record (C-TURN-02). */
  abstract readonly renderedEnd: ClaudeRenderedEnd;
  /** Claude can start another turn without a non-running status in between (C-API-38). */
  cancelInterruptRetry(): void {
    this.interruptOwner = Symbol();
  }

  protected override captureInterruptRetry(caller: AbortSignal) {
    if (this.ledger?.awaitingQueuedTurn) return undefined;
    const owner = this.interruptOwner;
    const noLaterCallerSubmission = this.stopCompletion.captureCallerWriteFence();
    return {
      delayMs: 250,
      canRetry: () =>
        owner === this.interruptOwner &&
        noLaterCallerSubmission() &&
        !caller.aborted &&
        this.controlQueue.activeKind !== "login" &&
        !composerHoldsInput(this.terminal) &&
        renderIsSettled(this.terminal) &&
        // Polling queued input would advance picker clearance and turn-end warnings.
        !this.isInputBlocked("interrupt_retry") &&
        // A dropped Enter can leave an ordinary message staged after its writer has released it.
        !this.composerInput.stagedFrame() &&
        // The composer is idle already, where a second Escape would do something else.
        !this.renderedEnd.isWaiting,
    };
  }

  readonly suspendGuidanceTurn = claudePromptStopBoundary(this.promptSubmissions);

  /**
   * Built on first use, because the base constructor wires callbacks into methods this class
   * overrides before this class's fields are initialized.
   */
  private get guidance(): ClaudeGuidanceLedger {
    this.ledger ??= openGuidanceLedger(this.closing.signal, (cause) => this.releaseHeldStop(cause));
    return this.ledger;
  }

  /** Claude can start a queued turn without firing a second submit hook. */
  get interruptTurnId(): string | undefined {
    return this.ledger?.queuedTurnPromptId ?? this.promptSubmissions?.activeNativeTurnId;
  }

  observeMainPreToolUse(event: ClaudeHookEvent): void {
    if (event.hook_event_name === "PreToolUse" && event["agent_id"] === undefined)
      this.ledger?.observeMainPreToolUse(claudePromptId(event["prompt_id"]));
  }

  /** Tool ends clear delivered guidance. For a main submit, reserve its prompt or guidance
   * before listeners run and return the callback that settles ownership. */
  recordPromptTurnHook(event: ClaudeHookEvent) {
    if (toolEnds.has(event.hook_event_name)) this.guidance.toolBoundary();
    if (event.hook_event_name !== "UserPromptSubmit" || event["agent_id"] !== undefined)
      return undefined;
    const answer = this.guidance.heard(claudePromptId(event["prompt_id"]));
    return (blocked: boolean) => {
      if (answer?.(blocked)) this.renderedEnd.noteNewTurn();
    };
  }

  captureEarlierStop(id: string | undefined) {
    return this.guidance.captureEarlierStop(id);
  }

  /** An ID that Elwood has not seen accepted is not known to be earlier. */
  isEarlierPrompt(id: string | undefined): boolean {
    return this.guidance.captureEarlierStop(id)();
  }

  ignoreEarlierStop(): void {
    this.statusEngine.submit("hook_turn_ended", {
      holdReason: "the Stop belongs to an earlier Claude prompt",
    });
  }

  /** `StopCompletion` reports each physical submission Elwood makes inside a Claude turn. */
  noteMidTurnSubmission(): void {
    this.guidance.written();
  }

  /** Earlier Stops are filtered out. A write or question change can still suppress
   * readiness while allowing this Stop to hold guidance. */
  submitStop(promptId: string | undefined, suppressReadiness: boolean): void {
    this.renderedEnd.noteStop();
    const hold = this.guidance.holdStop(promptId);
    if (!suppressReadiness || hold !== undefined) this.cancelInterruptRetry();
    if (suppressReadiness) return;
    if (hold === undefined) this.submitEvidence("hook_turn_ended");
    else this.statusEngine.submit("hook_turn_ended", { holdReason: holdReasons[hold] });
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible?: boolean,
    cause?: string,
  ): StatusDecision {
    let holdReason = this.renderedEnd.observe(kind, workingVisible, cause);
    // Asking releases a held Stop once no guidance is undecided, so only an actual end asks.
    if (holdReason === undefined && kind === "rendered_turn_ended") {
      const hold = this.guidance.holdRenderedEnd();
      if (hold !== undefined) holdReason = holdReasons[hold];
    }
    if (holdReason !== undefined) return this.statusEngine.submit(kind, { holdReason });
    return super.submitEvidence(kind, workingVisible, cause);
  }

  /** Runs from the ledger's timers and hook answers, so a throwing observer stays contained. */
  private releaseHeldStop(cause: GuidanceRelease): void {
    if (cause === "hung") this.emitWarningLater(queuedTurnUnconfirmedWarning(this.elwoodSessionId));
    runContained(() => void this.submitEvidence("hook_turn_ended", false, releaseReasons[cause]));
  }
}
