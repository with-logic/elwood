/** Gate writes and observe clearance for unchecked images (C-API-19, C-API-73, C-API-80). */
import type { ControlOperationKind } from "../../core/control-queue/traits.ts";
import type { AdmissionWrapper, ControlSubmitter } from "../../core/control-queue/types.ts";
import { elwoodError } from "../../core/errors.ts";
import { throwIfInputAborted } from "../../core/input/abort.ts";
import { submittedComposer } from "../../core/input/composer-cleanup.ts";
import type { PromptAcceptance } from "../../core/input/paste-guard.ts";
import { RenderWakeup } from "../../core/input/render-wakeup.ts";
import { captureNativePaintGeneration, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { SessionInputOwnership } from "./session-input.ts";

/** Bound how long an eligible write can wait for the composer, independently of receipts. */
const composerClearanceTimeoutMs = 15_000;
type PastedDraft = {
  readonly queued: boolean;
  readonly isRawMessageSubmission: boolean;
  readonly inputOwnershipSignal: AbortSignal;
  readonly cleared: () => boolean;
  acceptance: PromptAcceptance | undefined;
};

/**
 * `submit` records the draft's first physical Enter. Call `wait` before every queued
 * writer takes the input slot. Ordinary operations check clearance when either
 * writer is a raw message. An unchecked prompt can pass that wait (C-API-80).
 */
export function bindPreviousSubmissionGate(
  ownership: SessionInputOwnership,
  composerIsEmpty: () => boolean,
  submit: ControlSubmitter,
) {
  const terminal = ownership.automated;
  let priorDraft: PastedDraft | undefined;

  const write: ControlSubmitter = async (
    input,
    mode,
    signal,
    onSubmitted,
    beforeEnter,
    writeGuard,
  ) => {
    // Awaited input already holds the slot through verified consumption.
    if (mode === "command" || mode === "awaited_input")
      return submit(input, mode, signal, onSubmitted, beforeEnter, writeGuard);
    let draft: PastedDraft | undefined;
    let prepared: Parameters<NonNullable<typeof beforeEnter>>[1];
    try {
      await submit(
        input,
        mode,
        signal,
        () => {
          priorDraft = draft?.queued ? undefined : draft;
          onSubmitted?.();
          priorDraft?.acceptance?.submitted();
        },
        (...args) => {
          prepared = args[1];
          beforeEnter?.(...args);
          const paintedAfterEnter = captureNativePaintGeneration(terminal);
          const queued = args[1]?.queuedDraft === true;
          const cleared = () => {
            if (queued) prepared?.queue?.observeCallerDraft();
            return paintedAfterEnter() !== undefined && composerIsEmpty();
          };
          if (queued && args[1]?.queue) args[1].queue.cleared = cleared;
          draft = {
            acceptance: args[1]?.acceptance,
            queued,
            isRawMessageSubmission: mode === "raw_message",
            inputOwnershipSignal: ownership.signal(),
            cleared,
          };
        },
        writeGuard,
      );
      // Tab schedules another turn. The fresh empty frame closes the write;
      // the eventual submit hook cannot borrow another paste's receipt.
      if (draft?.queued) {
        await waitForClearComposer(terminal, draft.cleared, signal);
        submittedComposer(terminal);
      }
    } finally {
      if (prepared?.queuedDraft) prepared.finishQueuedDraft?.();
    }
  };

  const wait = (kind: ControlOperationKind, signal: AbortSignal): Promise<void> | undefined => {
    const draft = priorDraft;
    if (!draft || kind === "unchecked_prompt") return undefined;
    const needsClearance = draft.isRawMessageSubmission || kind === "raw_message";
    if (!needsClearance) return undefined;
    const cleared = () => {
      if (!draft.cleared()) return false;
      if (priorDraft === draft && !draft.acceptance) priorDraft = undefined;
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
      if (!prior?.acceptance) return cleanup(work, signal, origin);
      return prior.acceptance.accepted(signal).then(async (accepted) => {
        if (!(accepted || prior.cleared()))
          await waitForClearComposer(terminal, prior.cleared, signal);
        signal.throwIfAborted();
        prior.acceptance = undefined;
        return cleanup(work, signal, origin);
      });
    };
  // Repaints can preserve the previous draft. Raw input can revoke clearance
  // after the listener releases but before the next chip check.
  const observeClearance = () => {
    const draft = priorDraft;
    if (!draft || draft.inputOwnershipSignal.aborted) return undefined;
    let cleared = false;
    const release = subscribeRender(terminal, () => {
      if (draft.inputOwnershipSignal.aborted) return release();
      if (!draft.cleared()) return;
      cleared = true;
      release();
    });
    return { hasValidClearance: () => cleared && !draft.inputOwnershipSignal.aborted, release };
  };
  return { submit: write, wait, beforeNext, observeClearance };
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
