/** Tracks an unambiguous live API prompt and its receipt (PRD §5.4, C-API-70/71/73). */
import type { ApiPromptPresentation } from "../../../core/activity/prompt-presentation.ts";
import type { DeliveryReceipt } from "../../../core/delivery/receipt.ts";
import type { PasteDispatch, PasteGuard, PreparedPaste } from "../../../core/input/paste-guard.ts";
import {
  nativeRenderEvidenceIntact,
  onNativeRenderEvidenceInvalidated,
} from "../../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../../terminal/headless.ts";
import { onCallerInput } from "../session-input.ts";
import {
  matchesForwardedPrompt,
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
        return this.prepare(payload, canAssociatePrompt, prepared);
      },
      beforeCommand: () => {
        if (this.draft?.pasted) this.revoke();
      },
    };
  }

  private prepare(
    payload: string,
    canAssociate: boolean,
    prepared?: PreparedPaste,
  ): PasteDispatch | undefined {
    if (!this.track) return undefined;
    if (this.draft?.pasted) {
      this.revoke();
      return undefined;
    }
    const expectedNormalizedPrompt =
      canAssociate && payload.length <= maxCorrelatedPromptCodeUnits
        ? this.normalizePayload(payload, maxCorrelatedPromptCodeUnits)
        : undefined;
    const draft = new PromptSubmissionDraft(expectedNormalizedPrompt, prepared);
    this.draft = draft;
    if (prepared?.queue) prepared.finishQueuedDraft = () => this.finishQueuedDraft(draft);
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
  observeNativeSubmit(
    hook: NativePromptSubmit,
    onVerifiedEcho?: () => void,
  ): ApiPromptPresentation | undefined {
    const { turnId, nativePrompt, displayedNativeText, replayed } = hook;
    if (!this.track) return undefined;
    const prior = this.history.recordTurnId(turnId, replayed);
    if (prior === "untrackable") {
      this.revoke();
      return undefined;
    }
    const draft = this.draft;
    if (prior === undefined) return undefined;
    const freshEcho = hook.recordSharedEcho?.(prior === "new", this.activeNativeTurnId) === true;
    const permitsReuse = this.history.permitsReuse(turnId, draft, freshEcho);
    if (!draft?.entered || hook.queued) return undefined;
    const { api, expectedNormalizedPrompt } = draft;
    const reusedOrdinary = reusedTurnId[prior] && !permitsReuse;
    // A visible Claude queue hook can retire an ordinary send under a previously live ID.
    const canRetireOrdinarySend =
      prior === "live" && displayedNativeText !== undefined && api !== undefined;
    if (reusedOrdinary && !canRetireOrdinarySend) return undefined;
    const hasMatchingPrompt =
      nativePrompt !== undefined &&
      expectedNormalizedPrompt !== undefined &&
      matchesForwardedPrompt(
        nativePrompt,
        displayedNativeText,
        expectedNormalizedPrompt,
        this.normalizePayload,
      );
    if (!hasMatchingPrompt) {
      if (!reusedOrdinary) this.revoke();
      return undefined;
    }
    // A new-ID hook can replay retired text while a later identical send is pending.
    const verified = !(reusedOrdinary || this.history.hasRetiredPrompt(expectedNormalizedPrompt));
    // Ergonomic input can match its native echo without requesting API presentation.
    if (verified) onVerifiedEcho?.();
    if (!verified || api === undefined) {
      this.discardDraft();
      if (reusedOrdinary && !this.history.retirePrompt(expectedNormalizedPrompt)) this.revoke();
      return undefined;
    }
    this.draft = undefined;
    return draft.deliver(api, nativePrompt, turnId);
  }

  expire(receipt: DeliveryReceipt): void {
    if (this.draft?.api?.receipt === receipt) this.discardDraft();
  }
  private finishQueuedDraft(draft: PromptSubmissionDraft): void {
    if (this.draft === draft) this.discardDraft();
    const prompt = draft.expectedNormalizedPrompt;
    if (prompt !== undefined && !this.history.retirePrompt(prompt)) this.revoke();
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
