/** Observe native consumption of owned clear keys before releasing input (C-API-56). */
import { ElwoodError, elwoodError } from "../errors.ts";
import { interveningInput } from "../models/intervention.ts";
import {
  type InputTerminal,
  observeBudgetMs,
  throwIfInputAborted,
  waitForInput,
  writeUnsafe,
} from "./abort.ts";
import { composerClearKeys, unsafeWriteRetryMs } from "./constants.ts";

/**
 * Positive empty-composer evidence. The same cached rows and geometry share a
 * token. Only the native progress check establishes new PTY output after a write.
 * Return undefined until a completed frame proves the composer is empty.
 */
export type EmptyComposerObserver = () => object | undefined;

/** Distinguishes raw takeover from a clear timeout that can safely be retried. */
export class ComposerClearTakenOver extends ElwoodError {
  constructor() {
    super("wait_timeout", "Raw input replaced the staged composer during cleanup.");
  }
}

/**
 * Wait for fresh native empty input. Raw takeover synchronously calls onTakeover
 * before the caller's keys reach the PTY, then rejects with a distinct timeout.
 * Other clear timeouts retain the owned draft for cleanup retry.
 */
export async function clearOwnedComposer(
  terminal: InputTerminal,
  blocked: () => boolean,
  observeEmpty: EmptyComposerObserver,
  signal: AbortSignal,
  captureRenderProgress: () => () => boolean,
  onTakeover: ((raw: string) => void) | undefined,
): Promise<void> {
  const hold = () => {
    const raw = interveningInput(signal.reason);
    if (raw !== undefined) onTakeover?.(raw);
  };
  signal.addEventListener("abort", hold, { once: true });
  try {
    await clearAndObserveComposer(terminal, blocked, observeEmpty, signal, captureRenderProgress);
    throwIfInputAborted(signal);
  } catch {
    if (interveningInput(signal.reason) !== undefined) throw new ComposerClearTakenOver();
    throwIfInputAborted(signal);
    throw elwoodError("wait_timeout", "Could not clear the staged composer draft.");
  } finally {
    signal.removeEventListener("abort", hold);
  }
}

async function clearAndObserveComposer(
  terminal: InputTerminal,
  blocked: () => boolean,
  observeEmpty: EmptyComposerObserver,
  signal: AbortSignal,
  captureRenderProgress: () => () => boolean,
): Promise<void> {
  const before = observeEmpty();
  throwIfInputAborted(signal);
  const progressed = captureRenderProgress();
  await terminal.sendInput(composerClearKeys);
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new Error("Composer clear was not observed.")),
    observeBudgetMs,
  );
  const waiting = AbortSignal.any([signal, deadline.signal]);
  try {
    for (;;) {
      throwIfInputAborted(waiting);
      if (await writeUnsafe(terminal, { blocked }, waiting))
        throw new Error("Composer observation is unsafe.");
      const after = observeEmpty();
      if (after !== undefined && after !== before && progressed()) return;
      await waitForInput(unsafeWriteRetryMs, waiting);
    }
  } finally {
    clearTimeout(timer);
  }
}
