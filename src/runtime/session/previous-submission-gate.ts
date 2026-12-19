/** Gate writes and observe clearance for unchecked images (C-API-19, C-API-73, C-API-80). */
import type { ControlOperationKind } from "../../core/control-queue/traits.ts";
import type {
  AdmissionWrapper,
  ControlSubmitter,
  QueueAdmissionWrapper,
} from "../../core/control-queue/types.ts";
import { elwoodError } from "../../core/errors.ts";
import { throwIfInputAborted } from "../../core/input/abort.ts";
import { submittedComposer } from "../../core/input/composer-cleanup.ts";
import type { NativeComposerInput, PromptAcceptance } from "../../core/input/paste-guard.ts";
import { RenderWakeup } from "../../core/input/render-wakeup.ts";
import { sanitizePasteText } from "../../core/input/sanitize.ts";
import { captureNativePaintGeneration, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import {
  composerClearanceTimeoutMs,
  guardUnconfirmedSuccessor,
  needsFreshComposer,
  prepareSuccessorProof,
  type SuccessorProof,
  visibleDraftIdentity,
} from "./previous-draft-write-guard.ts";
import type { SessionInputOwnership } from "./session-input.ts";

type PastedDraft = {
  readonly queued: boolean;
  readonly isRawMessageSubmission: boolean;
  readonly inputOwnershipSignal: AbortSignal;
  readonly cleared: () => boolean;
  readonly renderedMarker: string | undefined;
  readonly identity: string | undefined;
  confirmation: PromptAcceptance | "unconfirmed" | undefined;
};
/** Track physical Enter and keep raw composer clearance outside the input slot (C-API-80). */
export function bindPreviousSubmissionGate(
  ownership: SessionInputOwnership,
  composerIsEmpty: () => boolean,
  composer: () => NativeComposerInput,
  submit: ControlSubmitter,
) {
  const terminal = ownership.automated;
  let priorDraft: PastedDraft | undefined;
  let successor: SuccessorProof | undefined;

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
    const guardedWrite =
      successor === undefined
        ? writeGuard
        : guardUnconfirmedSuccessor(composerIsEmpty, successor, writeGuard);
    try {
      await submit(
        input,
        mode,
        signal,
        () => {
          priorDraft = draft?.queued ? undefined : draft;
          onSubmitted?.();
          if (priorDraft) prepared?.acceptance?.submitted();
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
            confirmation: args[1]?.acceptance,
            queued,
            isRawMessageSubmission: mode === "raw_message",
            inputOwnershipSignal: ownership.signal(),
            cleared,
            renderedMarker: composer().renderedPasteMarker?.(args[0]),
            identity: prepared?.acceptance && visibleDraftIdentity(args[0]),
          };
        },
        guardedWrite,
      );
      // Tab holds the input slot until native clearance, independently of receipt attribution.
      if (draft?.queued) {
        await waitForDraftRelease(terminal, draft.cleared, signal);
        submittedComposer(terminal);
      }
    } finally {
      if (prepared?.queuedDraft) prepared.finishQueuedDraft?.();
    }
  };

  const waitForAcceptance = (draft: PastedDraft, signal: AbortSignal) => {
    const confirmation = draft.confirmation;
    if (typeof confirmation !== "object") return undefined;
    return confirmation.accepted(signal).then((accepted) => {
      signal.throwIfAborted();
      draft.confirmation = accepted ? undefined : "unconfirmed";
    });
  };

  const wait = (kind: ControlOperationKind, signal: AbortSignal): Promise<void> | undefined => {
    const draft = priorDraft;
    if (!draft || kind === "unchecked_prompt") return undefined;
    const needsClearance = draft.isRawMessageSubmission || kind === "raw_message";
    if (!needsClearance) return undefined;
    const canProceed = () => {
      if (!draft.cleared()) return draft.confirmation === "unconfirmed" && composerIsEmpty();
      if (priorDraft === draft && draft.confirmation === undefined) priorDraft = undefined;
      return true;
    };
    if (canProceed()) return undefined;
    return waitForDraftRelease(terminal, canProceed, signal, (waiting) =>
      waitForAcceptance(draft, waiting),
    );
  };
  const beforeNext =
    (cleanup: AdmissionWrapper): QueueAdmissionWrapper =>
    (work, signal, origin, operation) => {
      const draft = priorDraft;
      const run = () => cleanup(work, signal, origin);
      if (!draft) return run();
      const admit = async () => {
        if (draft.confirmation !== "unconfirmed") return run();
        const text = sanitizePasteText(operation.input);
        const marker = composer().renderedPasteMarker?.(text);
        const sameMarker = marker !== undefined && marker === draft.renderedMarker;
        const needsFresh = needsFreshComposer(operation);
        const clear = needsFresh || sameMarker ? draft.cleared : composerIsEmpty;
        if (!clear()) await waitForDraftRelease(terminal, clear, signal);
        if (needsFresh) return run();
        const proof = prepareSuccessorProof(terminal, composer, draft, text, marker);
        successor = proof;
        try {
          await cleanup(proof.preserveUnownedDraft(work), signal, origin);
        } finally {
          successor = undefined;
        }
      };
      const pending = waitForAcceptance(draft, signal);
      return pending ? pending.then(admit) : admit();
    };
  // Raw input can revoke clearance before the next image chip check.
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
