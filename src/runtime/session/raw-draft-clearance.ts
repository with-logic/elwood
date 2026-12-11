/** Keep raw dispatch from writing to, or leaving behind, an uncleared draft (C-API-19). */
import type { ControlOperationKind } from "../../core/control-queue/traits.ts";
import type { ControlSubmitter } from "../../core/control-queue/types.ts";
import { elwoodError } from "../../core/errors.ts";
import { throwIfInputAborted } from "../../core/input/abort.ts";
import { RenderWakeup } from "../../core/input/render-wakeup.ts";
import { captureNativePaintGeneration, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";

export const composerClearanceTimeoutMs = 15_000;
type PastedDraft = { readonly raw: boolean; readonly cleared: () => boolean };

export function bindRawDraftClearance(
  terminal: ElwoodTerminal,
  composerIsEmpty: () => boolean,
  submit: ControlSubmitter,
) {
  let priorDraft: PastedDraft | undefined;

  const write: ControlSubmitter = (input, mode, signal, onSubmitted, beforeEnter, writeGuard) => {
    // Awaited input already holds the slot through verified consumption.
    if (mode === "command" || mode === "awaited_input")
      return submit(input, mode, signal, onSubmitted, beforeEnter, writeGuard);
    let draft: PastedDraft | undefined;
    return submit(
      input,
      mode,
      signal,
      () => {
        priorDraft = draft;
        onSubmitted?.();
      },
      (...args) => {
        beforeEnter?.(...args);
        const paintedAfterEnter = captureNativePaintGeneration(terminal);
        draft = {
          raw: mode === "raw_message",
          cleared: () => paintedAfterEnter() !== undefined && composerIsEmpty(),
        };
      },
      writeGuard,
    );
  };

  const wait = (kind: ControlOperationKind, signal: AbortSignal): Promise<void> | undefined => {
    if (!priorDraft || (!priorDraft.raw && kind !== "raw_message")) return undefined;
    const draft = priorDraft;
    const cleared = () => {
      if (!draft.cleared()) return false;
      priorDraft = undefined;
      return true;
    };
    return cleared() ? undefined : waitForClearComposer(terminal, cleared, signal);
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
  }, composerClearanceTimeoutMs);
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
