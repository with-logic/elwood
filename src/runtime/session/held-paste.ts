/** Preserve native proof for a held ordinary paste while its terminal remains live (C-API-56). */
import { elwoodError } from "../../core/errors.ts";
import { observeBudgetMs } from "../../core/input/abort.ts";
import type { HeldPaste, StagedEnterEvidence } from "../../core/input/paste-guard.ts";
import { captureNativePaintGeneration, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { onCallerInput } from "./session-input.ts";

function escapeOnly(input: string | Uint8Array): boolean {
  return typeof input === "string" ? input === "\x1b" : input.length === 1 && input[0] === 27;
}

export function captureHeldPaste(
  terminal: ElwoodTerminal,
  evidence: StagedEnterEvidence,
  nativeSubmitOccurred: () => boolean,
): HeldPaste {
  const abort = new AbortController();
  let held = false;
  let dialogObserved = false;
  let deadline: number | undefined;
  let clearedAfterEscape: (() => boolean) | undefined;
  const fail = (reason: string) => abort.abort(elwoodError("wait_timeout", reason));
  const offRaw = onCallerInput(terminal, (input) => {
    if (escapeOnly(input) && !clearedAfterEscape && evidence.dialog() === "escape") {
      held = true;
      dialogObserved = true;
      const nativePaint = captureNativePaintGeneration(terminal);
      clearedAfterEscape = () => nativePaint?.() !== undefined;
      return;
    }
    fail("Caller input replaced the staged paste before Enter.");
  });
  const offRender = subscribeRender(terminal, () => {
    if (evidence.dialog() !== undefined) {
      held = true;
      dialogObserved = true;
    }
    evidence.readDraft(!dialogObserved);
  });
  return {
    signal: abort.signal,
    hold: () => {
      held = true;
    },
    verify: () => {
      if (!held) return true;
      const draft = evidence.readDraft(!dialogObserved);
      const superseded = nativeSubmitOccurred();
      if (!superseded && clearedAfterEscape?.() !== false && draft === "same") return true;
      deadline ??= performance.now() + observeBudgetMs;
      if (superseded || draft === "changed" || performance.now() >= deadline)
        fail("Could not verify the original staged paste before Enter.");
      return false;
    },
    dispose: () => {
      offRaw();
      offRender();
    },
  };
}
