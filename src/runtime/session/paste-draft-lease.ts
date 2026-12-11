/** Keep one paste's physical Enter authority through a native modal hold (C-API-56). */
import { elwoodError } from "../../core/errors.ts";
import { throwIfInputAborted } from "../../core/input/abort.ts";
import type { NativeDraftReader, PasteDraftLease } from "../../core/input/paste-guard.ts";
import { callerInputIntervention } from "../../core/models/intervention.ts";
import { subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { onCallerInput } from "./session-input.ts";

export function capturePasteDraftLease(
  terminal: ElwoodTerminal,
  proof: NativeDraftReader,
  inputBlocked: () => boolean,
  closing: AbortSignal,
): PasteDraftLease {
  const abort = new AbortController();
  let held = false;
  let entered = false;
  let rawInput = false;
  let repaintAfterEscape: (() => boolean) | undefined;
  const fail = (reason: string) => abort.abort(elwoodError("wait_timeout", reason));
  const offInput = onCallerInput(terminal, (input) => {
    const dismissal = entered || repaintAfterEscape ? undefined : proof.captureDismissal(input);
    if (dismissal) {
      held = true;
      repaintAfterEscape = dismissal;
    } else {
      rawInput = true;
      abort.abort(callerInputIntervention());
    }
  });
  const observe = () => {
    held ||= inputBlocked();
    const current = proof.observe(!(held || entered));
    held ||= current.blocked;
    return current.draft;
  };
  const offRender = subscribeRender(terminal, observe);
  const dispose = () => {
    offInput();
    offRender();
    closing.removeEventListener("abort", dispose);
  };
  closing.addEventListener("abort", dispose, { once: true });
  return {
    signal: abort.signal,
    hold: () => {
      held = true;
    },
    verify: (phase) => {
      throwIfInputAborted(abort.signal);
      const draft = observe();
      const needsDraftProof = held || phase === "recovery";
      const restored = (repaintAfterEscape?.() ?? true) && draft === "same";
      if (needsDraftProof && !restored) {
        const error = elwoodError(
          "wait_timeout",
          "Could not verify the original staged paste before Enter.",
        );
        if (phase === "first") abort.abort(error);
        throw error;
      }
      entered = true;
      offRender();
    },
    cleared: () => !rawInput && proof.observe(false).draft === "empty",
    dispose,
    supersede: () => {
      fail("A newer paste owns the composer.");
      dispose();
    },
  };
}
