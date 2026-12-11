/**
 * Holds a Claude `Stop` while guidance is still queued behind the turn it ends (PRD §6.5,
 * C-HOOK-24). The held `hook_turn_ended` is an ignored status decision, and so is Claude's idle
 * composer while guidance is still being screened or unheard; each names what it waits on. The
 * next `Stop`, the idle composer once nothing is undecided, guidance that is all blocked or
 * unheard, or the hang limit ends the turn. The last two name their cause on the decision that
 * marks the session ready, unless a prompt has blocked it, and the hang limit also reports
 * `queued_turn_unconfirmed`. A pending raw Enter also holds ready and queued writes until
 * Claude confirms the successor or Elwood retires the reservation (C-HOOK-11).
 */
import { runContained } from "../../../core/contained.ts";
import { isVouchedModelViewportCandidate } from "../../../core/models/viewport/candidate.ts";
import { queuedTurnUnconfirmedWarning } from "../../../core/warnings/queued-turn.ts";
import { rawStartUnconfirmedWarning } from "../../../core/warnings/raw-start.ts";
import { onCallerInput } from "../../../runtime/session/session-input.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../../runtime/status-evidence.ts";
import {
  captureNativePaintGeneration,
  settledPtySnapshot,
  subscribeRender,
} from "../../../terminal/cursor.ts";
import type { ClaudeHookEvent } from "../../hooks/index.ts";
import type { ClaudeHookEventName } from "../../hooks/names.ts";
import { claudePromptId } from "../../hooks/prompt-id.ts";
import { claudeViewportGrammar } from "../../models/grammar.ts";
import { claudePromptStopBoundary } from "../prompt-activity.ts";
import { ClaudeRawStarts, isRawEnter } from "../raw-start.ts";
import { ClaudeTurnEndSession } from "../turn-end-hold.ts";
import {
  type ClaudeGuidanceLedger,
  type GuidanceAnswer,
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
  private reportFrameFailure: () => void = () => undefined;
  readonly rawStarts = new ClaudeRawStarts(this.submissionLedger, () => this.reportFrameFailure());

  configureClaudeFrameObservers(reportFrameFailure: () => void): void {
    this.setQuestionRenderObserverFailureReporter(reportFrameFailure);
    this.reportFrameFailure = reportFrameFailure;
    let paintAfterEnter: (() => number | undefined) | undefined;
    const off = onCallerInput(this.terminal, (input) => {
      const readyRawEnter = this.everReady && isRawEnter(input);
      if (!readyRawEnter || this.isInputBlocked()) return;
      paintAfterEnter = captureNativePaintGeneration(this.terminal);
      this.rawStarts.reserve(() =>
        this.emitWarningLater(rawStartUnconfirmedWarning(this.elwoodSessionId)),
      );
    });
    const offRender = subscribeRender(this.terminal, () => {
      if (!this.submissionLedger.pendingRawStart || paintAfterEnter?.() === undefined) return;
      const frame = settledPtySnapshot(this.terminal);
      if (frame && isVouchedModelViewportCandidate(frame.text, claudeViewportGrammar))
        this.rawStarts.cancelUnheard();
    });
    this.closing.signal.addEventListener(
      "abort",
      () => {
        off();
        offRender();
        this.rawStarts.close();
      },
      { once: true },
    );
  }

  protected override queuedInputBlocked(): boolean {
    return this.submissionLedger.pendingRawStart !== undefined || super.queuedInputBlocked();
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

  /** Records a hook as it arrives; a queued `UserPromptSubmit` returns its handler's answer. */
  recordGuidanceHook(event: ClaudeHookEvent): GuidanceAnswer | undefined {
    if (toolEnds.has(event.hook_event_name)) this.guidance.toolBoundary();
    if (event.hook_event_name !== "UserPromptSubmit") return undefined;
    const promptId = claudePromptId(event["prompt_id"]);
    if (event["agent_id"] !== undefined) return this.guidance.heard(promptId);
    const reservation = this.rawStarts.captureSubmit();
    if (reservation)
      return (blocked) => {
        const outcome = this.rawStarts.settle(
          reservation,
          blocked ? "cancelled" : "accepted",
          promptId,
        );
        if (outcome !== "accepted") return;
        this.guidance.startRawTurn(promptId);
        this.submitEvidence("caller_submitted");
      };
    const generation = this.submissionLedger.captureCallerWriteFence();
    const answer = this.guidance.heard(promptId);
    return (blocked) => {
      if (!blocked && generation()) this.rawStarts.open(promptId);
      answer?.(blocked);
    };
  }

  /** `StopCompletion` reports each physical submission Elwood makes inside a Claude turn. */
  noteMidTurnSubmission(): void {
    this.guidance.written();
  }

  /** An unblocked `Stop`. One that a newer submission superseded only updates the ledger. */
  submitStop(promptId: string | undefined, superseded: boolean): void {
    const hold = this.guidance.holdStop(promptId);
    if (superseded) return;
    if (hold === undefined) this.submitEvidence("hook_turn_ended");
    else this.statusEngine.submit("hook_turn_ended", { holdReason: holdReasons[hold] });
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible?: boolean,
    cause?: string,
  ): StatusDecision {
    if (this.submissionLedger.pendingRawStart) {
      if (kind === "blocking_prompt_cleared") {
        if (!workingVisible)
          this.rawStarts.deferEnd(() => this.submitEvidence("rendered_turn_ended"));
        return super.submitEvidence(kind, true, cause);
      }
      if (kind === "hook_turn_ended" || kind === "rendered_turn_ended") {
        this.rawStarts.deferEnd(() => this.submitEvidence(kind, workingVisible, cause));
        return this.statusEngine.submit(kind, {
          holdReason: "A raw Claude submission is unresolved",
        });
      }
    }
    const hold = kind === "rendered_turn_ended" ? this.guidance.holdRenderedEnd() : undefined;
    if (hold !== undefined)
      return this.statusEngine.submit(kind, { holdReason: holdReasons[hold] });
    return super.submitEvidence(kind, workingVisible, cause);
  }

  /** Runs from the ledger's timers and hook answers, so a throwing observer stays contained. */
  private releaseHeldStop(cause: GuidanceRelease): void {
    if (cause === "hung") this.emitWarningLater(queuedTurnUnconfirmedWarning(this.elwoodSessionId));
    runContained(() => void this.submitEvidence("hook_turn_ended", false, releaseReasons[cause]));
  }
}
