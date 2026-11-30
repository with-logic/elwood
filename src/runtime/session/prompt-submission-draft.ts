/** Capture the actual PTY writes that can own a submit hook (PRD §5.4, C-API-70/71/73). */
import type { ApiPromptPresentation } from "../../core/activity/prompt-presentation.ts";
import type { DeliveryReceipt } from "../../core/delivery/receipt.ts";
import type { PasteDispatch } from "../../core/input/paste-guard.ts";
import { observeInputWrite } from "../../terminal/forwarded-input.ts";
import type { XtermTerminal } from "../../terminal/headless.ts";
import type { SubmitKind } from "./image-attach.ts";

export class PromptSubmissionDraft {
  readonly expectedNormalizedPrompt: string | undefined;
  pasted = false;
  entered = false;
  guidanceTurnId: string | undefined;
  api?: Pick<ApiPromptPresentation, "text" | "sendId"> & {
    readonly kind: SubmitKind;
    readonly receipt: DeliveryReceipt | undefined;
  };

  constructor(expectedNormalizedPrompt: string | undefined) {
    this.expectedNormalizedPrompt = expectedNormalizedPrompt;
  }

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
