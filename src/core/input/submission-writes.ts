/** PTY writes belonging to a single queued send (PRD §5.3, C-API-76). */
import {
  ElwoodError,
  SubmissionAbortedError,
  type SubmissionDispatchStage,
  SubmissionTimeoutError,
} from "../errors.ts";

export type SubmissionWrites = { dispatchStage: SubmissionDispatchStage };

const writesBySignal = new WeakMap<AbortSignal, SubmissionWrites | undefined>();

/** The queue passes the same physical lifetime to both attachments and text. */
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
): void {
  const evidence = signal && writesBySignal.get(signal);
  if (evidence) evidence.dispatchStage = dispatchStage;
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
