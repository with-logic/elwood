/** A failed Tab can lose erase authority without releasing the next writer. */
import { waitForInput } from "./abort.ts";
import { unsafeWriteRetryMs } from "./constants.ts";
import { withDraftDeadline } from "./draft-deadline.ts";
import type { NativePromptQueue } from "./paste-guard.ts";

export function waitForQueuedDraft(
  queue: NativePromptQueue | undefined,
  signal: AbortSignal,
  flush: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  if (!queue) return flush(signal);
  return withDraftDeadline(
    signal,
    15_000,
    "The previous message draft did not clear.",
    async (bounded) => {
      await flush(bounded);
      while (!queue.cleared()) await waitForInput(unsafeWriteRetryMs, bounded);
    },
  );
}

export async function recoverQueuedDraft(
  queue: NativePromptQueue | undefined,
  signal: AbortSignal,
  release: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  try {
    if (queue)
      await withDraftDeadline(signal, 1_000, "The queued draft could not be cleared.", release);
    else await release(signal);
  } catch {
    // Keep the original failure. The next writer must wait for clearance.
  }
}
