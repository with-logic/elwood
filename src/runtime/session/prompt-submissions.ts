/**
 * Tracks an unambiguous live API prompt and its receipt (PRD §5.4, C-API-70/71/73).
 * Only pending guidance written during a running turn can claim a hook under that turn's ID.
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
import { PromptSubmissionDraft } from "./prompt-submission-draft.ts";
import { PromptSubmissionHistory } from "./prompt-submission-history.ts";
import { onCallerInput } from "./session-input.ts";

const maxCorrelatedPromptCodeUnits = 65_536;
const reusedTurnId = { new: false, live: true, replay: true } as const;

export type PromptNormalizer = (
  payload: string,
  maxNormalizedCodeUnits: number,
) => string | undefined;

export class PromptSubmissions {
  private draft: PromptSubmissionDraft | undefined;
  private readonly history = new PromptSubmissionHistory();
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
  continueQueuedTurn(from: string, to: string): void {
    if (this.history.moveQueuedTurn(from, to) && this.draft?.guidanceTurnId === from)
      this.draft.guidanceTurnId = to;
  }

  /** Associate before publishing the hook activity. Claude supplies displayed text to normalize.
   * Codex supplies its canonical hook prompt directly. */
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
    const reusedOrdinary = reusedTurnId[prior] && !this.ownsGuidanceTurn(draft, turnId);
    // A visible Claude queue hook can retire an ordinary send under a previously live ID.
    const canRetireOrdinarySend =
      prior === "live" && displayedNativeText !== undefined && api !== undefined;
    if (reusedOrdinary && !canRetireOrdinarySend) return undefined;
    if (
      nativePrompt === undefined ||
      !hasPromptText(nativePrompt) ||
      expectedNormalizedPrompt === undefined ||
      (displayedNativeText === undefined
        ? nativePrompt
        : this.normalizePayload(displayedNativeText, maxCorrelatedPromptCodeUnits)) !==
        expectedNormalizedPrompt
    ) {
      if (!reusedOrdinary) this.revoke();
      return undefined;
    }
    // A new-ID hook can replay retired text while a later identical send is pending.
    if (reusedOrdinary || !api || this.history.hasRetiredPrompt(expectedNormalizedPrompt)) {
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
