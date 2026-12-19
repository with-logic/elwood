/** Gate writes and observe clearance for unchecked images (C-API-19, C-API-73, C-API-80). */
import type { ControlOperationKind } from "../../core/control-queue/traits.ts";
import type {
  AdmissionWrapper,
  ControlSubmitter,
  MessageWriteGuard,
} from "../../core/control-queue/types.ts";
import { elwoodError } from "../../core/errors.ts";
import { throwIfInputAborted } from "../../core/input/abort.ts";
import { submittedComposer } from "../../core/input/composer-cleanup.ts";
import type { NativeComposerInput, PromptAcceptance } from "../../core/input/paste-guard.ts";
import { RenderWakeup } from "../../core/input/render-wakeup.ts";
import { captureNativePaintGeneration, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { SessionInputOwnership } from "./session-input.ts";

const composerClearanceTimeoutMs = 15_000;
type PastedDraft = {
  readonly queued: boolean;
  readonly isRawMessageSubmission: boolean;
  readonly inputOwnershipSignal: AbortSignal;
  readonly cleared: () => boolean;
  readonly retained: (checkOtherDrafts?: boolean) => boolean;
  acceptance: PromptAcceptance | undefined;
  acceptanceUnconfirmed?: true;
};
/**
 * `submit` records the draft's first physical Enter. Call `wait` before every queued
 * writer takes the input slot. Ordinary operations check clearance when either
 * writer is a raw message. An unchecked prompt can pass that wait (C-API-80).
 */
export function bindPreviousSubmissionGate(
  ownership: SessionInputOwnership,
  composerIsEmpty: () => boolean,
  composer: () => NativeComposerInput,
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
    const predecessor = priorDraft;
    const guardedWrite: MessageWriteGuard | undefined = predecessor?.acceptanceUnconfirmed
      ? (phase) => {
          if (phase === "paste" && predecessor.retained(false))
            throw elwoodError("wait_timeout", "The previous message draft is still visible.", {
              dispatchStage: "none",
            });
          return writeGuard?.(phase) !== false;
        }
      : writeGuard;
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
          let occupied = false;
          const retained = (checkOtherDrafts = true) => {
            if (paintedAfterEnter() === undefined) return occupied;
            if (cleared()) occupied = false;
            else if (!occupied) {
              const native = composer();
              occupied =
                native.stagedFrameWithPayload?.(args[0]) === true ||
                (checkOtherDrafts && native.stagedFrame());
            }
            return occupied;
          };
          if (queued && args[1]?.queue) args[1].queue.cleared = cleared;
          draft = {
            acceptance: args[1]?.acceptance,
            queued,
            isRawMessageSubmission: mode === "raw_message",
            inputOwnershipSignal: ownership.signal(),
            cleared,
            retained,
          };
        },
        guardedWrite,
      );
      // Tab schedules another turn. The fresh empty frame closes the write;
      // the eventual submit hook cannot borrow another paste's receipt.
      if (draft?.queued) {
        await waitForDraftRelease(terminal, draft.cleared, signal);
        submittedComposer(terminal);
      }
    } finally {
      if (prepared?.queuedDraft) prepared.finishQueuedDraft?.();
    }
  };

  const waitForAcceptance = (draft: PastedDraft, signal: AbortSignal) =>
    draft.acceptance?.accepted(signal).then((accepted) => {
      signal.throwIfAborted();
      draft.acceptance = undefined;
      if (!accepted) draft.acceptanceUnconfirmed = true;
    });

  const wait = (kind: ControlOperationKind, signal: AbortSignal): Promise<void> | undefined => {
    const draft = priorDraft;
    if (!draft || kind === "unchecked_prompt") return undefined;
    const needsClearance = draft.isRawMessageSubmission || kind === "raw_message";
    if (!needsClearance) return undefined;
    const canProceed = () => {
      if (!draft.cleared()) return draft.acceptanceUnconfirmed === true && !draft.retained();
      if (priorDraft === draft && !draft.acceptance) priorDraft = undefined;
      return true;
    };
    if (canProceed()) return undefined;
    return waitForDraftRelease(terminal, canProceed, signal, (waiting) =>
      waitForAcceptance(draft, waiting),
    );
  };
  // After the confirmation deadline, only positive draft evidence keeps the hold.
  const beforeNext =
    (cleanup: AdmissionWrapper): AdmissionWrapper =>
    (work, signal, origin) => {
      const draft = priorDraft;
      const run = () => cleanup(work, signal, origin);
      if (!draft) return run();
      const admit = () =>
        draft.acceptanceUnconfirmed && draft.retained()
          ? waitForDraftRelease(terminal, draft.cleared, signal).then(run)
          : run();
      const pending = waitForAcceptance(draft, signal);
      return pending ? pending.then(admit) : admit();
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

async function waitForDraftRelease(
  terminal: ElwoodTerminal,
  canProceed: () => boolean,
  signal: AbortSignal,
  waitForAcceptance?: (signal: AbortSignal) => Promise<void> | undefined,
): Promise<void> {
  const deadline = new AbortController();
  const bounded = AbortSignal.any([signal, deadline.signal]);
  const timer = setTimeout(() => {
    deadline.abort(elwoodError("wait_timeout", "The previous message draft did not clear."));
  }, composerClearanceTimeoutMs);
  timer.unref?.();
  const frame = new RenderWakeup((listener) => {
    // Native clearance and the confirmation deadline can each wake the parked writer.
    void waitForAcceptance?.(bounded)?.then(listener, listener);
    return subscribeRender(terminal, listener);
  });
  try {
    for (;;) {
      frame.consume();
      throwIfInputAborted(bounded);
      if (canProceed()) return;
      await frame.wait(bounded);
    }
  } finally {
    clearTimeout(timer);
    deadline.abort();
    frame.dispose();
  }
}
