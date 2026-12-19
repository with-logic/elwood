/** PTY writes belonging to a single queued send (PRD §5.3, C-API-56/76). */
import {
  ElwoodError,
  SubmissionAbortedError,
  type SubmissionDispatchStage,
  SubmissionTimeoutError,
} from "../errors.ts";
import { submissionError } from "./abort.ts";

export type SubmissionWrites = {
  dispatchStage: SubmissionDispatchStage;
  /** Only awaited attachments retain the raw-input generation of the first physical paste. */
  imageDraft?: { owner?: AbortSignal | undefined };
};

const writesBySignal = new WeakMap<AbortSignal, SubmissionWrites | undefined>();

/** Track the same writes through attachment and any owner-guarded caption signal. */
export function trackSubmissionWrites(
  signal: AbortSignal,
  evidence: SubmissionWrites | undefined,
): void {
  writesBySignal.set(signal, evidence);
}

/** Record before handing bytes to the terminal, which may write and then fail. */
export function noteSubmissionWrite(
  signal: AbortSignal | undefined,
  dispatchStage: Exclude<SubmissionDispatchStage, "none">,
  imageOwner?: AbortSignal,
): void {
  const evidence = signal && writesBySignal.get(signal);
  if (!evidence) return;
  evidence.dispatchStage = dispatchStage;
  const draft = evidence.imageDraft;
  if (draft && imageOwner) draft.owner ??= imageOwner;
  // At the first Enter attempt, hand off to the existing empty-input guard.
  if (draft && dispatchStage === "submitted") draft.owner = undefined;
}

/** Return the first paste’s signal if an awaited image draft is staged. Reject a revoked draft. */
export function throwIfImageOwnerRevoked(signal: AbortSignal): AbortSignal | undefined {
  const owner = writesBySignal.get(signal)?.imageDraft?.owner;
  if (owner?.aborted) throw submissionError(owner.reason);
  return owner;
}

/** Decorate only timeouts from a send whose write lifetime has settled. */
export function submissionTimeout(error: Error, dispatchStage: SubmissionDispatchStage): Error {
  if (!(error instanceof ElwoodError) || error.code !== "wait_timeout") return error;
  return new SubmissionTimeoutError(error.message, dispatchStage, error.details);
}

/** The queue settles before it can report the furthest handoff for this operation. */
export function submissionRejection(error: Error, stage: SubmissionDispatchStage): Error {
  if (error instanceof SubmissionAbortedError) return new SubmissionAbortedError(stage);
  return submissionTimeout(error, stage);
}
