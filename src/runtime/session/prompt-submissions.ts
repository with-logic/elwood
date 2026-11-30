/**
 * Tracks an unambiguous live API prompt and its receipt (PRD §5.4, C-API-70/71/73).
 * Only pending guidance written during a running turn can claim a hook under that turn's ID.
 */
import type { ApiPromptPresentation } from "../../core/activity/prompt-presentation.ts";
import { hasPromptText } from "../../core/activity/prompt-text.ts";
import { type DeliveryReceipt, unconfirmed } from "../../core/delivery/receipt.ts";
import type { PasteDispatch, PasteGuard } from "../../core/input/paste-guard.ts";
import {
  nativeRenderEvidenceIntact,
  onNativeRenderEvidenceInvalidated,
} from "../../terminal/cursor.ts";
import { observeInputWrite } from "../../terminal/forwarded-input.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { SubmitKind } from "./image-attach.ts";
import { PromptSubmissionHistory } from "./prompt-submission-history.ts";
import { onCallerInput } from "./session-input.ts";

const maxCorrelatedPromptCodeUnits = 65_536;
const reusedTurnId = { new: false, live: true, replay: true } as const;

export type PromptNormalizer = (
  payload: string,
  maxNormalizedCodeUnits: number,
) => string | undefined;

type Submission = {
  readonly expectedNormalizedPrompt: string | undefined;
  pasted: boolean;
  entered: boolean;
  api?: Pick<ApiPromptPresentation, "text" | "sendId"> & {
    readonly kind: SubmitKind;
    readonly receipt: DeliveryReceipt | undefined;
  };
};

export class PromptSubmissions {
  private draft: Submission | undefined;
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
    const draft: Submission = { expectedNormalizedPrompt, pasted: false, entered: false };
    this.draft = draft;
    return (data, dispatch) =>
      observeInputWrite(
        this.terminal.xterm,
        (actual) => {
          if (actual !== data || this.draft !== draft) return undefined;
          if (data === "\r")
            return () => {
              draft.entered = draft.pasted;
              if (draft.entered) draft.api?.receipt?.track();
            };
          return () => {
            draft.pasted = true;
          };
        },
        dispatch,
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
        draft.api = { kind, text, receipt, ...(sendId === undefined ? {} : { sendId }) };
      }
      beforeEnter?.(payload);
    };
  }

  /** Cleanup can retire an unsubmitted draft only after native empty-composer proof. */
  cleared = (): void => {
    if (!this.draft?.entered) this.draft = undefined;
  };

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
    const reusedOrdinary = reusedTurnId[prior] && api?.kind !== "guidance";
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
      this.retireUnattributed();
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

  private retireUnattributed(): void {
    const draft = this.draft;
    this.draft = undefined;
    if (draft?.entered) draft.api?.receipt?.settle(unconfirmed("unattributed"));
  }

  revoke = (): void => {
    this.track = false;
    this.retireUnattributed();
    this.history.clear();
  };
}
