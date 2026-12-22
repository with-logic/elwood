/** Gate writes and observe clearance for unchecked images (C-API-19, C-API-73, C-API-80). */
import type { ControlOperationKind } from "../../core/control-queue/traits.ts";
import type {
  AdmissionWrapper,
  ControlSubmitter,
  QueueAdmissionWrapper,
} from "../../core/control-queue/types.ts";
import { ElwoodError } from "../../core/errors.ts";
import { submittedComposer } from "../../core/input/composer-cleanup.ts";
import { waitsForComposerDraftPaint } from "../../core/input/composer-owner.ts";
import type { NativeComposerInput, PromptAcceptance } from "../../core/input/paste-guard.ts";
import { sanitizePasteText } from "../../core/input/sanitize.ts";
import { captureNativePaintGeneration, subscribeRender } from "../../terminal/cursor.ts";
import {
  guardUnconfirmedSuccessor,
  needsFreshComposer,
  prepareSuccessorProof,
  retainQueuedDraft,
  type SuccessorProof,
  visibleDraftIdentity,
  waitForDraftRelease,
  waitForQueuedDraftRelease,
} from "./previous-draft-write-guard.ts";
import type { SessionInputOwnership } from "./session-input.ts";

type PastedDraft = {
  readonly queued: boolean;
  readonly isRawMessageSubmission: boolean;
  readonly inputOwnershipSignal: AbortSignal;
  readonly cleared: () => boolean;
  readonly renderedMarker: string | undefined;
  readonly identity: string | undefined;
  readonly attemptRecoveryEnter: ((signal: AbortSignal) => Promise<void>) | undefined;
  readonly paintedAfterSubmit: () => number | undefined;
  confirmation: PromptAcceptance | "unconfirmed" | undefined;
};
/** Track physical Enter and keep raw composer clearance outside the input slot (C-API-80). */
export function bindPreviousSubmissionGate(
  ownership: SessionInputOwnership,
  composerIsEmpty: () => boolean,
  composer: () => NativeComposerInput,
  submit: ControlSubmitter,
  closing: AbortSignal,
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
    let retained = false;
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
          const paintedAfterSubmit = captureNativePaintGeneration(terminal);
          const queued = args[1]?.queuedDraft === true;
          const cleared = () => {
            if (queued) prepared?.queue?.observeCallerDraft();
            return paintedAfterSubmit() !== undefined && composerIsEmpty();
          };
          if (queued && args[1]?.queue) args[1].queue.cleared = cleared;
          const acceptance = prepared?.acceptance;
          const retry = prepared?.attemptRecoveryEnter;
          draft = {
            confirmation: acceptance,
            queued,
            isRawMessageSubmission: mode === "raw_message",
            inputOwnershipSignal: ownership.signal(),
            cleared,
            renderedMarker:
              acceptance &&
              (prepared?.recoveryDraftMarker ?? composer().renderedPasteMarker?.(args[0])),
            identity: acceptance && visibleDraftIdentity(args[0]),
            attemptRecoveryEnter:
              retry &&
              ((waiting) =>
                retry(
                  waiting,
                  () =>
                    acceptance?.originalSendResolved?.() === true &&
                    paintedAfterSubmit() !== undefined,
                )),
            paintedAfterSubmit,
          };
        },
        guardedWrite,
      );
      // Tab holds the input slot until native clearance, independently of receipt attribution.
      if (draft?.queued) {
        try {
          await waitForQueuedDraftRelease(terminal, draft, signal, prepared);
        } catch (error) {
          if (
            !signal.aborted &&
            prepared?.queue?.submitted &&
            error instanceof ElwoodError &&
            error.code === "wait_timeout"
          )
            retained = retainQueuedDraft(terminal, draft, closing, prepared);
          throw error;
        }
        submittedComposer(terminal);
      }
    } finally {
      if (!retained && prepared?.queuedDraft) prepared.finishQueuedDraft?.();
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
    // A cancelled fallback paste must reach the cleanup slot before testing emptiness.
    if (waitsForComposerDraftPaint(terminal)) return undefined;
    const needsClearance = draft.isRawMessageSubmission || kind === "raw_message";
    if (!needsClearance) return undefined;
    const canProceed = () => {
      if (!draft.cleared()) return draft.confirmation === "unconfirmed" && composerIsEmpty();
      if (priorDraft === draft && draft.confirmation === undefined) priorDraft = undefined;
      return true;
    };
    if (canProceed()) return undefined;
    return waitForDraftRelease(terminal, canProceed, signal, {
      waitForWakeup: (waiting) => waitForAcceptance(draft, waiting),
      includeDraftClearanceHelp: () => draft.confirmation === "unconfirmed",
    });
  };
  const beforeNext =
    (cleanup: AdmissionWrapper): QueueAdmissionWrapper =>
    (work, signal, origin, operation) => {
      const draft = priorDraft;
      if (!draft) return cleanup(work, signal, origin);
      const waitForClearance = (clear: () => boolean) =>
        waitForDraftRelease(terminal, clear, signal, {
          attemptRecovery:
            operation.kind === "unchecked_prompt" ? draft.attemptRecoveryEnter : undefined,
          includeDraftClearanceHelp: () => true,
        });
      const admit = async () => {
        if (draft.confirmation !== "unconfirmed") return work();
        if (needsFreshComposer(operation)) {
          await waitForClearance(draft.cleared);
          return work();
        }
        const text = sanitizePasteText(operation.input);
        const marker = composer().renderedPasteMarker?.(text);
        const sameMarker = marker !== undefined && marker === draft.renderedMarker;
        const clear = sameMarker ? draft.cleared : composerIsEmpty;
        if (!clear()) await waitForClearance(clear);
        const proof = prepareSuccessorProof(
          terminal,
          composer,
          composerIsEmpty,
          draft,
          text,
          marker,
        );
        successor = proof;
        try {
          await proof.deferCleanupOnFailure(work);
        } finally {
          successor = undefined;
        }
      };
      const run = () => cleanup(admit, signal, origin);
      const pending = waitForAcceptance(draft, signal);
      return pending ? pending.then(run) : run();
    };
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
