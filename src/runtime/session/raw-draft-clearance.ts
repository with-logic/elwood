/** Protect the next raw paste until the prior Enter has cleared the native composer (C-API-19). */
import type { ControlSubmitter } from "../../core/control-queue/types.ts";
import { deliveryTimeoutMs } from "../../core/delivery/receipt.ts";
import { elwoodError } from "../../core/errors.ts";
import { throwIfInputAborted } from "../../core/input/abort.ts";
import { RenderWakeup } from "../../core/input/render-wakeup.ts";
import { captureNativePaintGeneration, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";

export function bindRawDraftClearance(
  terminal: ElwoodTerminal,
  composerIsEmpty: () => boolean,
  submit: ControlSubmitter,
) {
  let priorDraftCleared: (() => boolean) | undefined;

  const write: ControlSubmitter = (input, mode, signal, onSubmitted, beforeEnter, writeGuard) => {
    if (mode !== "raw_message")
      return submit(input, mode, signal, onSubmitted, beforeEnter, writeGuard);
    let draftCleared: (() => boolean) | undefined;
    return submit(
      input,
      mode,
      signal,
      () => {
        priorDraftCleared = draftCleared;
        onSubmitted?.();
      },
      (...args) => {
        beforeEnter?.(...args);
        const paintedAfterEnter = captureNativePaintGeneration(terminal);
        draftCleared = () => paintedAfterEnter() !== undefined && composerIsEmpty();
      },
      writeGuard,
    );
  };

  const wait = (signal: AbortSignal): Promise<void> | undefined => {
    const cleared = priorDraftCleared;
    if (!cleared || cleared()) return undefined;
    return waitForClearComposer(terminal, cleared, signal);
  };
  return { submit: write, wait };
}

async function waitForClearComposer(
  terminal: ElwoodTerminal,
  cleared: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  const deadline = new AbortController();
  const bounded = AbortSignal.any([signal, deadline.signal]);
  const timer = setTimeout(() => {
    deadline.abort(elwoodError("wait_timeout", "The previous message draft did not clear."));
  }, deliveryTimeoutMs);
  timer.unref?.();
  const frame = new RenderWakeup((listener) => subscribeRender(terminal, listener));
  try {
    for (;;) {
      frame.consume();
      throwIfInputAborted(bounded);
      if (cleared()) return;
      await frame.wait(bounded);
    }
  } finally {
    clearTimeout(timer);
    frame.dispose();
  }
}
