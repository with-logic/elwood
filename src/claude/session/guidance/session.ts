/**
 * Holds a Claude `Stop` while guidance is still queued behind the turn it ends (PRD §6.5,
 * C-HOOK-24). The held `hook_turn_ended` is an ignored status decision, and so is Claude's idle
 * composer while guidance is still being screened or unheard; each names what it waits on. The
 * next `Stop`, the idle composer once nothing is undecided, guidance that is all blocked or
 * unheard, or the hang limit ends the turn. The last two name their cause on the decision that
 * marks the session ready, unless a prompt has blocked it, and the hang limit also reports
 * `queued_turn_unconfirmed`.
 */
import { runContained } from "../../../core/contained.ts";
import { queuedTurnUnconfirmedWarning } from "../../../core/warnings/queued-turn.ts";
import { onCallerInput } from "../../../runtime/session/session-input.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../../runtime/status-evidence.ts";
import type { ClaudeHookEvent, ClaudeHookEventFor } from "../../hooks/index.ts";
import type { ClaudeHookEventName } from "../../hooks/names.ts";
import { claudePromptId } from "../../hooks/prompt-id.ts";
import { claudePromptStopBoundary } from "../prompt-activity.ts";
import { ClaudeSubmissionOwners } from "../submission-owners.ts";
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
  private readonly owners = new ClaudeSubmissionOwners(this.submissionLedger);
  private heldOwner: (() => boolean) | undefined;

  protected watchClaudeRawInput(): void {
    const off = onCallerInput(this.terminal, (input) => this.owners.noteRawKey(input));
    this.closing.signal.addEventListener("abort", off, { once: true });
  }

  readonly notePhysicalEnter: ClaudeSubmissionOwners["notePhysicalEnter"] = (identity, payload) =>
    this.owners.notePhysicalEnter(identity, payload);

  observeClaudeSubmit(
    event: ClaudeHookEventFor<"UserPromptSubmit">,
    replayed: boolean,
    guidance: boolean,
  ) {
    const id = claudePromptId(event["prompt_id"]);
    const confirm = this.owners.screenHook(event, replayed, guidance, this.everReady);
    return (blocked: boolean) => {
      const start = confirm?.(blocked);
      if (!start || this.closing.signal.aborted || !this.submissionLedger.owns(start)) return;
      this.guidance.beginRoot(id);
      if (this.status === "ready") this.submitEvidence("hook_turn_started");
    };
  }

  observeClaudeTurnRecord(item: unknown, id: string | undefined): void {
    if (!this.everReady || this.closing.signal.aborted) return;
    if (!this.owners.transcript(item, id)) return;
    this.guidance.beginRoot(id);
    if (this.status === "ready") this.submitEvidence("transcript_turn_started");
  }

  captureClaudeEnd(promptId: string | undefined, failure: boolean) {
    const continuation = !failure && this.guidance.hasHeldStop && this.heldOwner?.() === true;
    return this.owners.captureEnd(promptId, continuation);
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
    if (event["agent_id"] !== undefined) return undefined;
    if (toolEnds.has(event.hook_event_name)) this.guidance.toolBoundary();
    if (event.hook_event_name !== "UserPromptSubmit") return undefined;
    return this.guidance.heard(claudePromptId(event["prompt_id"]));
  }

  /** `StopCompletion` reports each physical submission Elwood makes inside a Claude turn. */
  noteMidTurnSubmission(): void {
    this.guidance.written();
  }

  /** An unblocked Stop must still own the native turn before it can affect guidance. */
  submitStop(promptId: string | undefined, superseded: boolean, ownsTurn: () => boolean): void {
    if (!ownsTurn()) return;
    this.heldOwner = ownsTurn;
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
    const hold =
      kind === "rendered_turn_ended" && this.heldOwner?.() === true
        ? this.guidance.holdRenderedEnd()
        : undefined;
    if (hold !== undefined)
      return this.statusEngine.submit(kind, { holdReason: holdReasons[hold] });
    return super.submitEvidence(kind, workingVisible, cause);
  }

  /** Runs from the ledger's timers and hook answers, so a throwing observer stays contained. */
  private releaseHeldStop(cause: GuidanceRelease): void {
    if (this.heldOwner?.() !== true) return;
    if (cause === "hung") this.emitWarningLater(queuedTurnUnconfirmedWarning(this.elwoodSessionId));
    runContained(() => void this.submitEvidence("hook_turn_ended", false, releaseReasons[cause]));
  }
}
