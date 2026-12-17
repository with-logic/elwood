/** Keep raw dispatch from writing to, or leaving behind, an uncleared draft (C-API-19). */
import type { ControlOperationKind } from "../../core/control-queue/traits.ts";
import type { AdmissionWrapper, ControlSubmitter } from "../../core/control-queue/types.ts";
import type { CodexPromptReceipt } from "../../core/delivery/codex-prompt-receipt.ts";
import { elwoodError } from "../../core/errors.ts";
import { throwIfInputAborted } from "../../core/input/abort.ts";
import { RenderWakeup } from "../../core/input/render-wakeup.ts";
import { captureNativePaintGeneration, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";

/** Bound how long an eligible write can wait for the composer, independently of receipts. */
const composerClearanceTimeoutMs = 15_000;
type PastedDraft = {
  readonly isRawMessageSubmission: boolean;
  readonly cleared: () => boolean;
  receipt: CodexPromptReceipt | undefined;
};

/**
 * `submit` records the draft's first physical Enter. Call `wait` before every queued
 * writer takes the input slot. Ordinary operations check clearance when either
 * writer is a raw message. An unchecked prompt can pass that wait (C-API-80).
 */
export function bindRawDraftClearance(
  terminal: ElwoodTerminal,
  composerIsEmpty: () => boolean,
  submit: ControlSubmitter,
) {
  let priorDraft: PastedDraft | undefined;

  const write: ControlSubmitter = (input, mode, signal, onSubmitted, beforeEnter, writeGuard) => {
    // Awaited input already holds the slot through verified consumption.
    if (mode === "command" || mode === "awaited_input")
      return submit(input, mode, signal, onSubmitted, beforeEnter, writeGuard);
    let draft: PastedDraft | undefined;
    return submit(
      input,
      mode,
      signal,
      () => {
        priorDraft = draft;
        draft?.receipt?.submitted();
        onSubmitted?.();
      },
      (...args) => {
        beforeEnter?.(...args);
        const paintedAfterEnter = captureNativePaintGeneration(terminal);
        draft = {
          receipt: args[1]?.codexPromptReceipt,
          isRawMessageSubmission: mode === "raw_message",
          cleared: () => paintedAfterEnter() !== undefined && composerIsEmpty(),
        };
      },
      writeGuard,
    );
  };

  const wait = (kind: ControlOperationKind, signal: AbortSignal): Promise<void> | undefined => {
    const draft = priorDraft;
    if (!draft || kind === "unchecked_prompt") return undefined;
    const needsClearance = draft.isRawMessageSubmission || kind === "raw_message";
    if (!needsClearance) return undefined;
    const cleared = () => {
      if (!draft.cleared()) return false;
      if (priorDraft === draft && !draft.receipt) priorDraft = undefined;
      return true;
    };
    return cleared() ? undefined : waitForClearComposer(terminal, cleared, signal);
  };
  // Hold the existing physical slot before any successor can attach images or paste.
  // The public send promise still resolves on the original Enter.
  const beforeNext =
    (cleanup: AdmissionWrapper): AdmissionWrapper =>
    (work, signal, origin) => {
      const prior = priorDraft;
      if (!prior?.receipt) return cleanup(work, signal, origin);
      return prior.receipt.accepted(signal).then(async (accepted) => {
        if (!(accepted || prior.cleared()))
          await waitForClearComposer(terminal, prior.cleared, signal);
        signal.throwIfAborted();
        prior.receipt = undefined;
        return cleanup(work, signal, origin);
      });
    };
  return { submit: write, wait, beforeNext };
}

async function waitForClearComposer(
  terminal: ElwoodTerminal,
  cleared: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  const deadline = new AbortController();
  const bounded = AbortSignal.any([signal, deadline.signal]);
  const timer = setTimeout(() => {
    deadline.abort(elwoodError("wait_timeout", "The previous message draft did not clear."));
  }, composerClearanceTimeoutMs);
  timer.unref?.();
  const frame = new RenderWakeup((listener) => subscribeRender(terminal, listener));
  try {
    for (;;) {
      frame.consume();
      throwIfInputAborted(bounded);
      if (cleared()) return;
      await frame.wait(bounded);
    }
  } finally {
    clearTimeout(timer);
    frame.dispose();
  }
}
