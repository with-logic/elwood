/** Bound waits for native draft evidence while retaining the caller's cancellation. */
import { elwoodError } from "../errors.ts";

export async function withDraftDeadline<T>(
  signal: AbortSignal | undefined,
  ms: number,
  message: string,
  work: (bounded: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(elwoodError("wait_timeout", message)), ms);
  timer.unref?.();
  try {
    return await work(signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal);
  } finally {
    clearTimeout(timer);
  }
}
