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
  inputBlocked: () => boolean,
): HeldPaste {
  const abort = new AbortController();
  let held = false;
  let rawTakeover = false;
  let deadline: number | undefined;
  let nativePaintAfterEscape: (() => boolean) | undefined;
  const fail = (reason: string) => abort.abort(elwoodError("wait_timeout", reason));
  const offRaw = onCallerInput(terminal, (input) => {
    if (escapeOnly(input) && !nativePaintAfterEscape && evidence.dialog() === "escape") {
      held = true;
      const nativePaint = captureNativePaintGeneration(terminal);
      nativePaintAfterEscape = () => nativePaint?.() !== undefined;
      return;
    }
    rawTakeover = true;
    fail("Caller input replaced the staged paste before Enter.");
  });
  const observeDraft = () => evidence.observeDraft(!held);
  const offRender = subscribeRender(terminal, () => {
    if (inputBlocked() || evidence.dialog() !== undefined) held = true;
    observeDraft();
  });
  return {
    signal: abort.signal,
    hold: () => {
      held = true;
    },
    verify: () => {
      if (!held) return true;
      const draft = observeDraft();
      const escapeConfirmed = nativePaintAfterEscape === undefined || nativePaintAfterEscape();
      if (escapeConfirmed && draft === "same") return true;
      deadline ??= performance.now() + observeBudgetMs;
      if (draft === "changed" || draft === "empty" || performance.now() >= deadline)
        fail("Could not verify the original staged paste before Enter.");
      return false;
    },
    cleanupEvidence: () => (rawTakeover ? undefined : observeDraft),
    dispose: () => {
      offRaw();
      offRender();
    },
  };
}
