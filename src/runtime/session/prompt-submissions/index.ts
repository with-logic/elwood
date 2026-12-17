/** Tracks an unambiguous live API prompt and its receipt (PRD §5.4, C-API-70/71/73). */
import type { ApiPromptPresentation } from "../../../core/activity/prompt-presentation.ts";
import type { DeliveryReceipt } from "../../../core/delivery/receipt.ts";
import type { PasteDispatch, PasteGuard } from "../../../core/input/paste-guard.ts";
import {
  nativeRenderEvidenceIntact,
  onNativeRenderEvidenceInvalidated,
} from "../../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../../terminal/headless.ts";
import { onCallerInput } from "../session-input.ts";
import {
  maxCorrelatedPromptCodeUnits,
  type NativePromptSubmit,
  type PromptCaller,
  type PromptNormalizer,
  PromptSubmissionDraft,
} from "./draft.ts";
import { PromptSubmissionHistory, reusedTurnId } from "./history.ts";

export type { PromptNormalizer } from "./draft.ts";
export class PromptSubmissions {
  private draft: PromptSubmissionDraft | undefined;
  private readonly history = new PromptSubmissionHistory();
  private isGuidanceTurnEligible?: (turnId: string) => boolean;
  private readonly terminal: ElwoodTerminal;
  private readonly normalizePayload: PromptNormalizer;
  private track = true;

  constructor(terminal: ElwoodTerminal, closing: AbortSignal, normalizePayload: PromptNormalizer) {
    this.terminal = terminal;
    this.normalizePayload = normalizePayload;
    const stopInput = onCallerInput(terminal, this.revoke);
    const stopRender = onNativeRenderEvidenceInvalidated(terminal, this.revoke);
    closing.addEventListener(
      "abort",
      () => {
        stopInput();
        stopRender();
        this.revoke();
      },
      { once: true },
    );
  }

  guard(guard: PasteGuard): PasteGuard {
    return {
      ...guard,
      // Claude's working composer is empty to every send; only guidance can claim a reused ID.
      observePaste: (payload, empty, _guidance, prepared) => {
        // Even a forced prompt requires intact native output for attribution.
        if (!nativeRenderEvidenceIntact(this.terminal)) return this.prepare(payload, false);
        const canAssociatePrompt =
          prepared?.hasInputTargetOverride === true ||
          Boolean(empty ?? guard.workingEmptyFrame?.());
        return this.prepare(payload, canAssociatePrompt);
      },
      beforeCommand: () => {
        if (this.draft?.pasted) this.revoke();
      },
    };
  }

  private prepare(payload: string, canAssociate: boolean): PasteDispatch | undefined {
    if (!this.track) return undefined;
    if (this.draft?.pasted) {
      this.revoke();
      return undefined;
    }
    const expectedNormalizedPrompt =
      canAssociate && payload.length <= maxCorrelatedPromptCodeUnits
        ? this.normalizePayload(payload, maxCorrelatedPromptCodeUnits)
        : undefined;
    const draft = new PromptSubmissionDraft(expectedNormalizedPrompt);
    this.draft = draft;
    return draft.observe(
      this.terminal.xterm,
      () => this.draft === draft,
      () => {
        const turn = this.activeNativeTurnId;
        return turn !== undefined && this.isGuidanceTurnEligible?.(turn) !== false
          ? turn
          : undefined;
      },
    );
  }

  /** Retain the caller's text and receipt just before the first Enter. */
  captureCaller(caller: PromptCaller): NonNullable<PromptCaller["beforeEnter"]> {
    return (...args) => {
      this.draft?.captureCaller(caller);
      caller.beforeEnter?.(...args);
    };
  }

  /** Cleanup can retire an unsubmitted draft only after native empty-composer proof. */
  cleared = (): void => {
    if (!this.draft?.entered) this.discardDraft();
  };

  endTurn(): void {
    this.history.endTurn();
  }

  get activeNativeTurnId(): string | undefined {
    return this.history.runningTurnId;
  }

  get pendingGuidanceTurnId(): string | undefined {
    return this.draft?.guidanceTurnId;
  }

  bindGuidanceTurnEligibility(isEligible: (turnId: string) => boolean): void {
    this.isGuidanceTurnEligible = isEligible;
  }

  /** Transfer ownership to a turn whose authenticated submit has already been recorded. */
  transferGuidanceTurn(originTurnId: string, nextTurnId: string): void {
    const draft = this.draft;
    if (this.history.activateRecordedTurn(nextTurnId) && draft?.guidanceTurnId === originTurnId)
      draft.guidanceTurnId = nextTurnId;
  }

  /** Associate the authenticated submit before notifying receipt listeners. Only a verified
   * match returns an API presentation. An unresolved draft can be retired without one. */
  observeNativeSubmit({
    turnId,
    nativePrompt,
    displayedNativeText,
    replayed,
  }: NativePromptSubmit): ApiPromptPresentation | undefined {
    if (!this.track) return undefined;
    const prior = this.history.recordTurnId(turnId, replayed);
    if (prior === "untrackable") {
      this.revoke();
      return undefined;
    }
    const draft = this.draft;
    if (prior === undefined || !draft?.entered) return undefined;
    const { api } = draft;
    const reusedOrdinary =
      reusedTurnId[prior] &&
      !this.history.ownsGuidanceTurn(turnId, draft.guidanceTurnId, draft.api?.kind);
    // A visible Claude queue hook can retire an ordinary send under a previously live ID.
    const canRetireOrdinarySend =
      prior === "live" && displayedNativeText !== undefined && api !== undefined;
    if (reusedOrdinary && !canRetireOrdinarySend) return undefined;
    if (
      !(nativePrompt && draft.matches(nativePrompt, displayedNativeText, this.normalizePayload))
    ) {
      if (!(reusedOrdinary || this.history.isExpiredEcho(nativePrompt, displayedNativeText)))
        this.revoke();
      return undefined;
    }
    const expectedNormalizedPrompt = draft.expectedNormalizedPrompt;
    // A new-ID hook can replay retired text while a later identical send is pending.
    const missingPresentation = api === undefined;
    const replaysRetiredPrompt =
      !(reusedOrdinary || missingPresentation) &&
      this.history.hasRetiredPrompt(expectedNormalizedPrompt);
    if (reusedOrdinary || missingPresentation || replaysRetiredPrompt) {
      this.discardDraft();
      if (reusedOrdinary) this.retirePrompt(expectedNormalizedPrompt);
      return undefined;
    }
    this.draft = undefined;
    api.receipt?.settle({ outcome: "delivered", turnId });
    return {
      text: api.text,
      ...(api.sendId === undefined ? {} : { sendId: api.sendId }),
      nativePrompt,
      promptProvenance: { origin: "api", input: "pasted" },
      turnId,
    };
  }

  /** A late echo of an expired send cannot own a subsequent identical paste. */
  expire(receipt: DeliveryReceipt): void {
    const draft = this.draft;
    if (draft?.api?.receipt !== receipt || !draft.expectedNormalizedPrompt) return;
    this.discardDraft();
    this.retirePrompt(draft.expectedNormalizedPrompt);
  }

  private retirePrompt(text: string): void {
    if (!this.history.retirePrompt(text)) this.revoke();
  }

  private discardDraft(): void {
    const draft = this.draft;
    this.draft = undefined;
    draft?.api?.receipt?.retire();
  }

  revoke = (): void => {
    this.track = false;
    this.discardDraft();
    this.history.clear();
  };
}
