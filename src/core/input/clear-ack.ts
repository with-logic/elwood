/** Observe native consumption of owned clear keys before releasing input (C-API-56). */
import { elwoodError } from "../errors.ts";
import {
  clearStagedComposer,
  type InputTerminal,
  observeBudgetMs,
  resizeWriteGuard,
  throwIfInputAborted,
  waitForInput,
  writeUnsafe,
} from "./abort.ts";
import { composerClearKeys, unsafeWriteRetryMs } from "./constants.ts";
import type { StagedDraftState } from "./paste-guard.ts";

/** The awaited writer's acceptance check when cleanup runs. */
export type ConsumedProof = () => boolean;
export type ComposerDraft = {
  rawInputSignal: AbortSignal;
  pending: boolean;
  consumed?: ConsumedProof;
  heldProof?: () => StagedDraftState;
};

export async function clearUntrackedComposer(terminal: InputTerminal, blocked?: () => boolean) {
  const sameResize = resizeWriteGuard(terminal);
  if (!(await writeUnsafe(terminal, { blocked: () => blocked?.() === true })) && sameResize())
    await clearStagedComposer(terminal);
}

/**
 * Positive empty-composer evidence. The same cached rows and geometry share a
 * token. Only the native progress check establishes new PTY output after a write.
 * Return undefined until a completed frame proves the composer is empty.
 */
export type EmptyComposerObserver = () => object | undefined;

/** A rejected held paste needs fresh authority before cleanup can send clear keys. */
export async function clearOwnedComposer(
  terminal: InputTerminal,
  blocked: () => boolean,
  observeEmpty: EmptyComposerObserver,
  signal: AbortSignal,
  captureRenderProgress: () => () => boolean,
  observeHeldDraft: (() => StagedDraftState) | undefined,
): Promise<void> {
  const proof = observeHeldDraft?.();
  if (proof === "empty") return;
  if (proof === "changed" || proof === "unknown")
    throw elwoodError("wait_timeout", "Could not verify the staged draft for cleanup.");
  try {
    await clearAndObserveComposer(terminal, blocked, observeEmpty, signal, captureRenderProgress);
  } catch {
    throwIfInputAborted(signal);
    throw elwoodError("wait_timeout", "Could not clear the staged composer draft.");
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
