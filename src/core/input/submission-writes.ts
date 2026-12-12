/** PTY writes belonging to a single queued send (PRD §5.3, C-API-76). */
import { ElwoodError, SubmissionTimeoutError, type SubmissionWriteState } from "../errors.ts";

export type SubmissionWrites = { written: SubmissionWriteState };

const writesBySignal = new WeakMap<AbortSignal, SubmissionWrites>();

/** The queue passes the same physical lifetime to both attachments and text. */
export function trackSubmissionWrites(signal: AbortSignal, evidence: SubmissionWrites): void {
  writesBySignal.set(signal, evidence);
}

/** Record before handing bytes to the terminal, which may write and then fail. */
export function noteSubmissionWrite(
  signal: AbortSignal | undefined,
  written: Exclude<SubmissionWriteState, "none">,
): void {
  const evidence = signal && writesBySignal.get(signal);
  if (evidence) evidence.written = written;
}

/** Decorate only timeouts from a send whose write lifetime has settled. */
export function submissionTimeout(error: Error, written: SubmissionWriteState): Error {
  if (!(error instanceof ElwoodError) || error.code !== "wait_timeout") return error;
  return new SubmissionTimeoutError(error.message, written, error.details);
}
