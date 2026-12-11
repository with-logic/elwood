/** Abort-aware timing, dialog holds, and composer cleanup for queued input (PRD §5.3/§5.9, C-API-56). */

import { repaintClock } from "../../terminal/cursor.ts";
import type { XtermTerminal } from "../../terminal/headless.ts";
import { renderCursorOf } from "../../terminal/render-cursor.ts";
import type { MessageWriteGuard } from "../control-queue/types.ts";
import { elwoodError } from "../errors.ts";
import { isCallerInputIntervention } from "../models/intervention.ts";
import type { ScreenTerminal } from "../models/tui-screen.ts";
import { composerClearKeys, unsafeWriteRetryMs } from "./constants.ts";
import { observeRender } from "./render-observation.ts";

/**
 * The narrow terminal surface the queued-input helpers drive. `settled` resolves once
 * every PTY byte received so far has been rendered and observed, and `renderFailed`
 * reports a render that did not happen; write-only test doubles omit both.
 */
export type InputTerminal = {
  sendInput(data: string | Uint8Array): void | Promise<void>;
  settled?(): Promise<void>;
  readonly renderFailed?: boolean;
  readonly xterm?: XtermTerminal | undefined;
};

/**
 * A terminal whose received output can be observed before a write. Model-picker keys
 * require it, so no caller can drive the picker without the barrier (C-API-56).
 */
export type ObservedTerminal = ScreenTerminal &
  Pick<InputTerminal, "xterm"> & {
    settled(): Promise<void>;
    readonly renderFailed: boolean;
  };

export function waitForInput(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal === undefined) return delayUnref(ms);
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(inputAbortError(signal));
      return;
    }
    const aborted = () => {
      clearTimeout(timer);
      reject(inputAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", aborted);
      resolve();
    }, ms);
    timer.unref?.();
    signal.addEventListener("abort", aborted, { once: true });
  });
}

/** An unreferenced sleep: a pending settle delay never keeps the host alive by itself. */
function delayUnref(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/** One bounded attempt to observe received output: sustained output or a render backlog can exceed it. */
export const observeBudgetMs = 1_000;

/** A physical key can only use an observation from the current resize generation. */
export function resizeWriteGuard(terminal: InputTerminal): () => boolean {
  const repaint = repaintClock(terminal.xterm);
  const generation = repaint?.generation;
  return () => repaint?.pending !== true && repaint?.generation === generation;
}

/** Preserve ordinary dialog dismissal unless a native owner held the staged Enter. */
export function guardStagedEnter(guard: MessageWriteGuard, raw?: AbortSignal): () => boolean {
  let held = false;
  return () => {
    const allowed = guard("enter");
    held ||= !allowed;
    if (held) throwIfInputAborted(raw);
    return allowed;
  };
}

/** A synchronous ownership scan may deliver output after the last asynchronous observation. */
export function captureWriteBlock(terminal: InputTerminal, blocked?: () => boolean): () => boolean {
  const cursor = terminal.xterm && renderCursorOf(terminal.xterm);
  const arrival = cursor?.arrival;
  return () =>
    terminal.renderFailed === true || cursor?.arrival !== arrival || blocked?.() === true;
}

/** Recheck resize authority in the same continuation that dispatches the queued write. */
export async function writeWhenSafe<T>(
  terminal: InputTerminal,
  guard: { readonly blocked?: () => boolean } | undefined,
  signal: AbortSignal | undefined,
  dispatch: () => T | Promise<T>,
  allowed?: () => boolean,
): Promise<T> {
  for (;;) {
    const sameResize = resizeWriteGuard(terminal);
    // A terminal with a settlement method must observe received output before dispatch.
    const observesOutput = terminal.settled !== undefined;
    if (observesOutput || guard?.blocked?.() || !sameResize())
      while (!signal?.aborted && (await writeUnsafe(terminal, guard, signal)))
        await delayUnref(unsafeWriteRetryMs);
    throwIfInputAborted(signal);
    if (allowed && sameResize()) {
      const writeBlocked = captureWriteBlock(terminal, guard?.blocked);
      const permitted = allowed();
      // An ownership check can publish native evidence to synchronous listeners.
      throwIfInputAborted(signal);
      if (!permitted || writeBlocked()) {
        await waitForInput(unsafeWriteRetryMs, signal);
        continue;
      }
    }
    if (sameResize()) return dispatch();
  }
}

/**
 * True while a write must be withheld. `blocked` reads the last OBSERVED frame, and
 * rendering is asynchronous (§4.1): a dialog can be received yet unrendered, where
 * writing would type into it. So first observe everything received. When that cannot
 * be done — observation does not complete within the budget, a render has failed,
 * or the wait was cancelled — the screen cannot be
 * vouched for and the answer is `true`: fail closed, never write through.
 * Awaited ownership uses `waitForRender` to wait cancellably for the shared pass,
 * rather than repeatedly timing out and retrying an unchanged render backlog.
 */
export async function writeUnsafe(
  terminal: InputTerminal,
  guard?: { readonly blocked?: () => boolean },
  signal?: AbortSignal,
  waitForRender = false,
): Promise<boolean> {
  if (signal?.aborted) return true; // an abort listener added now would never fire
  const repaint = repaintClock(terminal.xterm);
  if (
    terminal.settled &&
    !(await observeRender(
      terminal.settled(),
      signal,
      waitForRender ? undefined : observeBudgetMs,
      repaint,
    ))
  )
    return true;
  return repaint?.pending === true || terminal.renderFailed === true || guard?.blocked?.() === true;
}

/**
 * `view` behind `source`'s received-output barrier, so a picker key written through it is
 * decided on everything received and withheld when that cannot be observed (C-API-56).
 * `renderFailed` stays live: a render can fail after the view is made.
 */
export function behindReceivedOutputBarrier(
  source: ObservedTerminal,
  view: ScreenTerminal,
): ObservedTerminal {
  return {
    xterm: source.xterm,
    snapshot: () => view.snapshot(),
    sendInput: (input) => view.sendInput(input),
    subscribeRender: view.subscribeRender,
    settled: () => source.settled(),
    get renderFailed() {
      return source.renderFailed;
    },
  };
}

export function throwIfInputAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw inputAbortError(signal);
}

export function inputAbortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Submission aborted.");
}

/** Raw takeover of awaited turn input reports submission failure, preserving other errors (§5.3). */
export function submissionError(error: unknown): unknown {
  return isCallerInputIntervention(error)
    ? elwoodError("wait_timeout", "Raw input replaced the staged turn input.")
    : error;
}

export async function clearStagedComposer(terminal: InputTerminal): Promise<void> {
  try {
    await terminal.sendInput(composerClearKeys);
  } catch {
    // Best-effort: preserve the cancellation as the primary outcome.
  }
}
