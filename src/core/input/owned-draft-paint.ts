/** An unverified working draft can lose erase authority without releasing the next writer. */
import { throwIfInputAborted, waitForInput } from "./abort.ts";
import { unsafeWriteRetryMs } from "./constants.ts";
import { withDraftDeadline } from "./draft-deadline.ts";
import type { ExplicitDraftPaint } from "./paste-guard.ts";

export function waitForDraftPaint(
  cleared: (() => boolean) | undefined,
  signal: AbortSignal,
  flush: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  if (!cleared) return flush(signal);
  return withDraftDeadline(
    signal,
    15_000,
    "The previous message draft did not clear.",
    async (bounded) => {
      await flush(bounded);
      while (!cleared()) await waitForInput(unsafeWriteRetryMs, bounded);
    },
  );
}

export async function recoverPaintedDraft(
  draft: ExplicitDraftPaint | undefined,
  signal: AbortSignal,
  release: (signal: AbortSignal) => Promise<unknown>,
): Promise<void> {
  try {
    if (draft)
      await withDraftDeadline(signal, 1_000, "The working draft could not be cleared.", release);
    else await release(signal);
  } catch {
    // Keep the original failure. The next writer must wait for clearance.
  }
}

export async function flushPendingDraft(
  signal: AbortSignal,
  closing: AbortSignal,
  pendingOwner: () => AbortSignal | undefined,
  tryRelease: (signal: AbortSignal) => Promise<boolean>,
): Promise<void> {
  for (let owner = pendingOwner(); owner; owner = pendingOwner()) {
    const observe = AbortSignal.any([signal, closing, owner]);
    try {
      if (await tryRelease(observe)) break;
      await waitForInput(unsafeWriteRetryMs, observe);
    } catch (error) {
      if (pendingOwner()) throw error;
    }
  }
  throwIfInputAborted(signal);
  throwIfInputAborted(closing);
}
