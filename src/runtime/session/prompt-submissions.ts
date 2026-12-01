/**
 * Tracks an unambiguous live API prompt and its receipt (PRD §5.4, C-API-70/71/73).
 */
import type { ApiPromptPresentation } from "../../core/activity/prompt-presentation.ts";
import { hasPromptText } from "../../core/activity/prompt-text.ts";
import type { DeliveryReceipt } from "../../core/delivery/receipt.ts";
import type { PasteDispatch, PasteGuard } from "../../core/input/paste-guard.ts";
import {
  nativeRenderEvidenceIntact,
  onNativeRenderEvidenceInvalidated,
} from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { SubmitKind } from "./image-attach.ts";
import {
  matchesForwardedPrompt,
  maxCorrelatedPromptCodeUnits,
  type PromptNormalizer,
  PromptSubmissionDraft,
} from "./prompt-submission-draft.ts";
import { PromptSubmissionHistory, type ReplayedQueuedTurn } from "./prompt-submission-history.ts";
import { onCallerInput } from "./session-input.ts";

export type { PromptNormalizer } from "./prompt-submission-draft.ts";
export class PromptSubmissions {
  private draft: PromptSubmissionDraft | undefined;
  private readonly history = new PromptSubmissionHistory();
  readonly pauseGuidanceForStop = this.history.pauseGuidanceForStop;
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
      observePaste: (payload, empty) =>
        this.prepare(
          payload,
          nativeRenderEvidenceIntact(this.terminal)
            ? (empty ?? guard.workingEmptyFrame?.())
            : undefined,
        ),
      beforeCommand: () => {
        if (this.draft?.pasted) this.revoke();
      },
    };
  }

  private prepare(payload: string, empty: object | undefined): PasteDispatch | undefined {
    if (!this.track) return undefined;
    if (this.draft?.pasted) {
      this.revoke();
      return undefined;
    }
    const expectedNormalizedPrompt =
      empty && payload.length <= maxCorrelatedPromptCodeUnits
        ? this.normalizePayload(payload, maxCorrelatedPromptCodeUnits)
        : undefined;
    const draft = new PromptSubmissionDraft(expectedNormalizedPrompt);
    this.draft = draft;
    return draft.observe(
      this.terminal.xterm,
      () => this.draft === draft,
      () => this.history.runningTurnId,
    );
  }

  /** Retain the caller's text and receipt just before the first Enter. */
  captureCaller(
    text: string,
    sendId: string | undefined,
    beforeEnter: ((payload: string) => void) | undefined,
    kind: SubmitKind,
    receipt?: DeliveryReceipt,
  ): (payload: string) => void {
    return (payload) => {
      const draft = this.draft;
      if (
        draft?.expectedNormalizedPrompt !== undefined &&
        text.length <= maxCorrelatedPromptCodeUnits
      ) {
        const tracked =
          draft.pasted && hasPromptText(draft.expectedNormalizedPrompt) ? receipt : undefined;
        tracked?.expectEnter();
        draft.api = { kind, text, receipt: tracked, ...(sendId === undefined ? {} : { sendId }) };
      }
      beforeEnter?.(payload);
    };
  }

  /** Cleanup can retire an unsubmitted draft only after native empty-composer proof. */
  cleared = (): void => {
    if (!this.draft?.entered) this.discardDraft();
  };

  /** Only a native turn ID that is still active can authorize same-turn guidance. */
  endTurn(): void {
    this.history.endTurn();
  }

  /** Claude can re-screen queued guidance under the ID of its next turn after interrupt. */
  continueQueuedTurn(turn: ReplayedQueuedTurn): void {
    if (this.history.moveQueuedTurn(turn) && this.draft?.guidanceTurnId === turn.originTurnId)
      this.draft.guidanceTurnId = turn.replayTurnId;
  }

  /** Associate before publishing. Normalize Claude's displayed text, or use Codex's hook prompt. */
  observeNativeSubmit({
    turnId,
    nativePrompt,
    displayedNativeText,
    replayed,
  }: {
    readonly turnId: string;
    readonly nativePrompt: string | undefined;
    readonly displayedNativeText?: string | undefined;
    readonly replayed?: boolean;
  }): ApiPromptPresentation | undefined {
    if (!this.track) return undefined;
    const prior = this.history.recordTurnId(turnId, replayed);
    if (prior === "untrackable") {
      this.revoke();
      return undefined;
    }
    const draft = this.draft;
    if (prior === undefined || !draft?.entered) return undefined;
    const { api, expectedNormalizedPrompt } = draft;
    const reusedOrdinary = prior !== "new" && !this.ownsGuidanceTurn(draft, turnId);
    // A visible Claude queue hook can retire an ordinary send under a previously live ID.
    const canRetireOrdinarySend =
      prior === "live" && displayedNativeText !== undefined && api !== undefined;
    if (reusedOrdinary && !canRetireOrdinarySend) return undefined;
    if (
      nativePrompt === undefined ||
      expectedNormalizedPrompt === undefined ||
      !matchesForwardedPrompt(
        nativePrompt,
        displayedNativeText,
        expectedNormalizedPrompt,
        this.normalizePayload,
      )
    ) {
      if (!reusedOrdinary) this.revoke();
      return undefined;
    }
    // A new-ID hook can replay retired text while a later identical send is pending.
    const missingPresentation = api === undefined;
    const replaysRetiredPrompt =
      !(reusedOrdinary || missingPresentation) &&
      this.history.hasRetiredPrompt(expectedNormalizedPrompt);
    if (reusedOrdinary || missingPresentation || replaysRetiredPrompt) {
      this.discardDraft();
      if (reusedOrdinary && !this.history.retirePrompt(expectedNormalizedPrompt)) this.revoke();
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

  private ownsGuidanceTurn(draft: PromptSubmissionDraft, turnId: string): boolean {
    return (
      draft.api?.kind === "guidance" && this.history.ownsGuidanceTurn(turnId, draft.guidanceTurnId)
    );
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
