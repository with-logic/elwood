/** An unverified working draft can lose erase authority without releasing the next writer. */
import { waitForInput } from "./abort.ts";
import { unsafeWriteRetryMs } from "./constants.ts";
import { withDraftDeadline } from "./draft-deadline.ts";
import type { ExplicitDraftPaint } from "./paste-guard.ts";

export function waitForDraftPaint(
  draft: ExplicitDraftPaint | undefined,
  signal: AbortSignal,
  flush: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  if (!draft) return flush(signal);
  return withDraftDeadline(
    signal,
    15_000,
    "The previous message draft did not clear.",
    async (bounded) => {
      await flush(bounded);
      while (!draft.cleared()) await waitForInput(unsafeWriteRetryMs, bounded);
    },
  );
}

export async function recoverPaintedDraft(
  draft: ExplicitDraftPaint | undefined,
  signal: AbortSignal,
  release: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  try {
    if (draft)
      await withDraftDeadline(signal, 1_000, "The working draft could not be cleared.", release);
    else await release(signal);
  } catch {
    // Keep the original failure. The next writer must wait for clearance.
  }
}
