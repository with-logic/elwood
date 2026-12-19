/** Observe native consumption of owned clear keys before releasing input (C-API-56). */
import { elwoodError } from "../errors.ts";
import {
  type InputTerminal,
  observeBudgetMs,
  throwIfInputAborted,
  waitForInput,
  writeUnsafe,
  writeWhenSafe,
} from "./abort.ts";
import { composerClearKeys, unsafeWriteRetryMs } from "./constants.ts";
import type { ExplicitDraftPaint } from "./paste-guard.ts";

/**
 * Positive empty-composer evidence. The same cached rows and geometry share a
 * token. Only the native progress check establishes new PTY output after a write.
 * Return undefined until a completed frame proves the composer is empty.
 */
export type EmptyComposerObserver = () => object | undefined;

/** Fresh native empty input following a dialog Escape. */
export type ModalEscapeClearance = { readonly isCleared: () => boolean };

/** Capture clearance evidence synchronously before a raw dismissal is forwarded. */
export type CaptureModalEscape = (input: string | Uint8Array) => ModalEscapeClearance | undefined;

export function prepareComposerClear(
  terminal: InputTerminal,
  blocked: () => boolean,
  observeEmpty: EmptyComposerObserver,
  captureRenderProgress: () => () => boolean,
  writeBlocked: () => boolean,
): (signal: AbortSignal, paint?: ExplicitDraftPaint) => Promise<void> {
  return async (signal, paint) => {
    try {
      await clearAndObserveComposer(
        terminal,
        blocked,
        observeEmpty,
        signal,
        captureRenderProgress,
        writeBlocked,
        paint,
      );
    } catch {
      throwIfInputAborted(signal);
      throw elwoodError("wait_timeout", "Could not clear the staged composer draft.");
    }
  };
}

async function clearAndObserveComposer(
  terminal: InputTerminal,
  blocked: () => boolean,
  observeEmpty: EmptyComposerObserver,
  signal: AbortSignal,
  captureRenderProgress: () => () => boolean,
  writeBlocked: () => boolean,
  paint: ExplicitDraftPaint | undefined,
): Promise<void> {
  const before = observeEmpty();
  throwIfInputAborted(signal);
  const progressed = await writeWhenSafe(terminal, { blocked: writeBlocked }, signal, () => {
    if (paint?.cleared()) return undefined;
    const proof = captureRenderProgress();
    return Promise.resolve(terminal.sendInput(composerClearKeys)).then(() => proof);
  });
  if (!progressed) return;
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
