/** Capture the actual PTY writes that can own a submit hook (PRD §5.4, C-API-70/71/73). */
import type { ApiPromptPresentation } from "../../../core/activity/prompt-presentation.ts";
import { hasPromptText } from "../../../core/activity/prompt-text.ts";
import type { TextSubmissionKind } from "../../../core/control-queue/traits.ts";
import type { DeliveryReceipt } from "../../../core/delivery/receipt.ts";
import type {
  BeforePasteEnter,
  PasteDispatch,
  PreparedPaste,
} from "../../../core/input/paste-guard.ts";
import { observeInputWrite } from "../../../terminal/forwarded-input.ts";
import type { XtermTerminal } from "../../../terminal/headless.ts";

export const maxCorrelatedPromptCodeUnits = 65_536;

export type PromptNormalizer = (
  payload: string,
  maxNormalizedCodeUnits: number,
) => string | undefined;

export type NativePromptSubmit = {
  readonly turnId: string;
  readonly nativePrompt: string | undefined;
  readonly displayedNativeText?: string | undefined;
  readonly replayed?: boolean;
  readonly queued?: boolean;
  /** Record this hook once, even without a draft, and return its eligibility for shared-turn matching. */
  readonly recordSharedEcho?: (firstSubmit: boolean, activeTurnId: string | undefined) => boolean;
};

export type PromptCaller = {
  readonly text: string;
  readonly sendId: string | undefined;
  readonly kind: TextSubmissionKind;
  readonly receipt?: DeliveryReceipt | undefined;
  readonly beforeEnter?: BeforePasteEnter | undefined;
};

/** Claude compares normalized display text; Codex supplies its canonical native prompt. */
export function matchesForwardedPrompt(
  nativePrompt: string,
  displayedText: string | undefined,
  expected: string,
  normalize: PromptNormalizer,
): boolean {
  if (!hasPromptText(nativePrompt)) return false;
  const actual =
    displayedText === undefined
      ? nativePrompt
      : normalize(displayedText, maxCorrelatedPromptCodeUnits);
  return actual === expected;
}

export class PromptSubmissionDraft {
  readonly expectedNormalizedPrompt: string | undefined;
  private readonly prepared: PreparedPaste | undefined;
  pasted = false;
  entered = false;
  guidanceTurnId: string | undefined;
  explicitPromptTurnId: string | undefined;
  api?: Pick<ApiPromptPresentation, "text" | "sendId"> & {
    readonly kind: TextSubmissionKind;
    readonly receipt: DeliveryReceipt | undefined;
  };

  constructor(expectedNormalizedPrompt: string | undefined, prepared?: PreparedPaste) {
    this.prepared = prepared;
    this.expectedNormalizedPrompt = expectedNormalizedPrompt;
  }

  /** Attach the caller evidence just before the first Enter. */
  captureCaller({ text, sendId, kind, receipt }: PromptCaller): void {
    if (this.expectedNormalizedPrompt === undefined || text.length > maxCorrelatedPromptCodeUnits)
      return;
    const tracked =
      !this.prepared?.queuedDraft && this.pasted && hasPromptText(this.expectedNormalizedPrompt)
        ? receipt
        : undefined;
    tracked?.expectEnter();
    this.api = { kind, text, receipt: tracked, ...(sendId === undefined ? {} : { sendId }) };
  }

  /** Wrap dispatch to record the first forwarded paste and Enter. At Enter, capture the
   * active native turn ID for guidance or an explicit prompt and open its receipt window. */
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
          if (data !== (this.prepared?.queuedDraft ? "\t" : "\r")) {
            return () => {
              this.pasted = true;
            };
          }
          return () => {
            if (!this.pasted || this.entered) return;
            this.entered = true;
            if (this.prepared?.acceptance && !this.prepared.queuedDraft)
              this.explicitPromptTurnId = runningTurn();
            if (this.api?.kind === "guidance") this.guidanceTurnId = runningTurn();
            this.api?.receipt?.track();
          };
        },
        dispatch,
      );
  }

  /** A native match releases its physical gate even if the send rejected after Enter. */
  deliver(
    api: NonNullable<PromptSubmissionDraft["api"]>,
    nativePrompt: string,
    turnId: string,
  ): ApiPromptPresentation {
    if (turnId === this.explicitPromptTurnId) this.prepared?.onSharedTurn?.(turnId);
    this.prepared?.retainedPrompt?.confirm(turnId);
    this.prepared?.acceptance?.confirmNative();
    api.receipt?.settle({ outcome: "delivered", turnId });
    return {
      text: api.text,
      ...(api.sendId === undefined ? {} : { sendId: api.sendId }),
      nativePrompt,
      promptProvenance: { origin: "api", input: "pasted" },
      turnId,
    };
  }
}
