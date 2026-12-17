/** Capture the actual PTY writes that can own a submit hook (PRD §5.4, C-API-70/71/73). */
import type { ApiPromptPresentation } from "../../../core/activity/prompt-presentation.ts";
import { hasPromptText } from "../../../core/activity/prompt-text.ts";
import type { TextSubmissionKind } from "../../../core/control-queue/traits.ts";
import type { DeliveryReceipt } from "../../../core/delivery/receipt.ts";
import type { BeforePasteEnter, PasteDispatch } from "../../../core/input/paste-guard.ts";
import { observeInputWrite } from "../../../terminal/forwarded-input.ts";
import type { XtermTerminal } from "../../../terminal/headless.ts";

export const maxCorrelatedPromptCodeUnits = 65_536;

export type PromptNormalizer = (
  payload: string,
  maxNormalizedCodeUnits: number,
) => string | undefined;

export type PromptCaller = {
  readonly text: string;
  readonly sendId: string | undefined;
  readonly kind: TextSubmissionKind;
  readonly receipt?: DeliveryReceipt | undefined;
  readonly beforeEnter?: BeforePasteEnter | undefined;
};

/** Native submit evidence provided by the adapter. */
export type NativePromptSubmit = {
  readonly turnId: string;
  readonly nativePrompt: string | undefined;
  readonly displayedNativeText?: string | undefined;
  readonly replayed?: boolean;
};

export class PromptSubmissionDraft {
  readonly expectedNormalizedPrompt: string | undefined;
  pasted = false;
  entered = false;
  guidanceTurnId: string | undefined;
  api?: Pick<ApiPromptPresentation, "text" | "sendId"> & {
    readonly kind: TextSubmissionKind;
    readonly receipt: DeliveryReceipt | undefined;
  };

  constructor(expectedNormalizedPrompt: string | undefined) {
    this.expectedNormalizedPrompt = expectedNormalizedPrompt;
  }

  /** A hook must echo the canonical payload physically forwarded for this draft. */
  matches(
    nativePrompt: string,
    displayed: string | undefined,
    normalize: PromptNormalizer,
  ): this is this & { expectedNormalizedPrompt: string } {
    const expected = this.expectedNormalizedPrompt;
    if (expected === undefined || !hasPromptText(nativePrompt)) return false;
    return (
      (displayed === undefined
        ? nativePrompt
        : normalize(displayed, maxCorrelatedPromptCodeUnits)) === expected
    );
  }

  /** Attach the caller evidence just before the first Enter. */
  captureCaller({ text, sendId, kind, receipt }: PromptCaller): void {
    if (this.expectedNormalizedPrompt === undefined || text.length > maxCorrelatedPromptCodeUnits)
      return;
    const tracked =
      this.pasted && hasPromptText(this.expectedNormalizedPrompt) ? receipt : undefined;
    tracked?.expectEnter();
    this.api = { kind, text, receipt: tracked, ...(sendId === undefined ? {} : { sendId }) };
  }

  /** Wrap dispatch to record the first forwarded paste and Enter. At Enter, capture the
   * active native turn ID for guidance and open the receipt's confirmation window. */
  observe(
    terminal: XtermTerminal,
    current: () => boolean,
    runningTurn: () => string | undefined,
  ): PasteDispatch {
    return (data, dispatch) =>
      observeInputWrite(
        terminal,
        (actual) => {
          if (actual !== data || !current()) return undefined;
          if (data !== "\r") {
            return () => {
              this.pasted = true;
            };
          }
          return () => {
            if (!this.pasted || this.entered) return;
            this.entered = true;
            if (this.api?.kind === "guidance") this.guidanceTurnId = runningTurn();
            this.api?.receipt?.track();
          };
        },
        dispatch,
      );
  }
}
