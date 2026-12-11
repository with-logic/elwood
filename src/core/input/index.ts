/**
 * Shared PTY input submission helpers for adapter sessions.
 * Implements PRD §5.3 prompt and command submission semantics (C-API-31).
 */

import type { ControlSubmitMode } from "../control-queue/index.ts";
import type { ControlSubmitter, MessageWriteGuard } from "../control-queue/types.ts";
import { elwoodError } from "../errors.ts";
import {
  type InputTerminal,
  submissionError,
  throwIfInputAborted,
  writeWhenSafe,
} from "./abort.ts";
import { writeCommand } from "./command.ts";
import {
  enteredComposer,
  rejectHeldComposer,
  requestComposerCleanup,
  stageComposer,
  submittedComposer,
} from "./composer-cleanup.ts";
import { bracketedPasteEnd, bracketedPasteStart } from "./constants.ts";
import { bindPasteDispatch } from "./paste-dispatch.ts";
import type { BeforePasteEnter, PasteGuard, PreparedPaste } from "./paste-guard.ts";
import { preparePasteNudges } from "./paste-nudge.ts";
import { sanitizePasteText } from "./sanitize.ts";
import { writeStagedEnter } from "./staged-enter.ts";

export type { PasteGuard, RecoveryComposer } from "./paste-guard.ts";
export { sanitizePasteText } from "./sanitize.ts";

export const commandEnterDelayMs = 150;
export const pasteSettleDelayMs = 150;
export const pasteNudgeDelayMs = 1_000;
export { arrowDown, arrowUp, pasteNudgeAttempts } from "./constants.ts";

/** Explicitly best-effort input for startup/recovery automation. */
export function ignoreInputFailure(input: void | Promise<void>): void {
  void Promise.resolve(input).catch(() => undefined);
}

/**
 * Writes a bracketed paste and submits it.
 *
 * The TUIs ingest bracketed pastes asynchronously; an Enter concatenated into
 * the same PTY write races that ingestion and can be dropped, leaving the prompt
 * staged but never submitted (long personas hit this reliably). The Enter
 * follows after a settle delay; bounded re-Enters require staged content.
 * An authenticated UserPromptSubmit hook permanently revokes recovery, including when textless.
 *
 * A held ordinary Enter needs positive native proof of its paste (C-API-56).
 */
async function writePastedPrompt(
  terminal: InputTerminal,
  prompt: string,
  mode: Exclude<ControlSubmitMode, "command">,
  guard?: PasteGuard,
  signal?: AbortSignal,
  settleDelayMs = pasteSettleDelayMs,
  nudgeDelayMs = pasteNudgeDelayMs,
  onSubmitted?: () => void,
  beforeEnter?: BeforePasteEnter,
  messageWriteGuard?: MessageWriteGuard,
): Promise<void> {
  const prepared: PreparedPaste = {};
  const awaitInputConsumption = mode === "awaited_input";
  const trackRawInput = awaitInputConsumption || messageWriteGuard !== undefined;
  const { payload, nudges, nudgeSignal, writeFirstEnter, heldPaste } = await writeWhenSafe(
    terminal,
    guard,
    signal,
    async () => {
      // Keep caller text inside bracketed paste, including embedded end sentinels (§5.3).
      const payload = sanitizePasteText(prompt);
      const guidance = mode === "guidance";
      const recovery = guard?.captureRecovery?.(guidance);
      const priorEmptyFrame = guard?.emptyFrame?.();
      const observe = guard?.observePaste?.(payload, priorEmptyFrame, guidance, prepared);
      const { write, writeEnter, writeFirstEnter } = bindPasteDispatch(
        terminal,
        observe,
        guard?.forwardFirstEnter,
        guidance,
      );
      const rawInputSignal = stageComposer(terminal, payload);
      const nudgeSignal =
        rawInputSignal && signal
          ? AbortSignal.any([rawInputSignal, signal])
          : (rawInputSignal ?? signal);
      const nudges = preparePasteNudges(
        terminal,
        guard,
        payload,
        nudgeSignal,
        nudgeDelayMs,
        priorEmptyFrame,
        messageWriteGuard
          ? () => recovery?.revoked() === true || !messageWriteGuard("recovery")
          : recovery?.revoked,
        writeEnter,
      );
      const heldPaste = mode === "pasted_input" ? guard?.captureHeldPaste?.(payload) : undefined;
      try {
        await write(`${bracketedPasteStart}${payload}${bracketedPasteEnd}`);
      } catch (error) {
        heldPaste?.dispose();
        throw error;
      }
      return { payload, nudges, nudgeSignal, writeFirstEnter, heldPaste };
    },
    messageWriteGuard && (() => messageWriteGuard("paste")),
  );
  try {
    await writeStagedEnter(
      terminal,
      guard,
      { rawAware: trackRawInput ? nudgeSignal : signal, queue: signal },
      heldPaste,
      messageWriteGuard,
      settleDelayMs,
      () => {
        nudges?.beforeEnter();
        guard?.beforeEnter?.();
        beforeEnter?.(payload, prepared);
        return writeFirstEnter();
      },
    );
    if (awaitInputConsumption) enteredComposer(terminal, nudges?.enteredInputConsumed);
    else submittedComposer(terminal);
    onSubmitted?.();
    if (awaitInputConsumption) {
      if (!(await nudges?.awaitEmptyInput()))
        throw elwoodError("wait_timeout", "Turn input remained staged after submission attempts.");
      throwIfInputAborted(nudgeSignal);
    }
    // The awaited queue operation and composer share the verified input-consumption boundary.
    if (awaitInputConsumption) submittedComposer(terminal);
    else nudges?.start();
  } catch (error) {
    if (heldPaste?.signal.aborted) rejectHeldComposer(terminal, heldPaste.cleanupEvidence());
    else if (trackRawInput || signal?.aborted)
      await requestComposerCleanup(terminal, guard?.blocked);
    throw trackRawInput ? submissionError(error) : error;
  } finally {
    heldPaste?.dispose();
  }
}

export async function writeQueuedInput(
  terminal: InputTerminal,
  input: string,
  mode: ControlSubmitMode,
  guard?: PasteGuard,
  signal?: AbortSignal,
  enterDelayMs = commandEnterDelayMs,
  onSubmitted?: () => void,
  beforeEnter?: BeforePasteEnter,
  messageWriteGuard?: MessageWriteGuard,
): Promise<void> {
  const pasted = (mode: Exclude<ControlSubmitMode, "command">) => () =>
    writePastedPrompt(
      terminal,
      input,
      mode,
      guard,
      signal,
      undefined,
      undefined,
      onSubmitted,
      beforeEnter,
      messageWriteGuard,
    );
  const submitters: Readonly<Record<ControlSubmitMode, () => Promise<void>>> = {
    // Resolve only after the input's submitting Enter has dispatched, so the next
    // queued operation cannot write into the composer first (FIFO).
    pasted_input: pasted("pasted_input"),
    guidance: pasted("guidance"),
    awaited_input: pasted("awaited_input"),
    command: () => writeCommand(terminal, input, enterDelayMs, guard, signal),
  };
  await submitters[mode]();
}

/** Bind the session terminal while preserving physical-submission evidence (C-ATTN-02). */
export function queuedInputSubmitter(terminal: InputTerminal, guard: PasteGuard): ControlSubmitter {
  return (input, mode, signal, onSubmitted, beforeEnter, messageWriteGuard) =>
    writeQueuedInput(
      terminal,
      input,
      mode,
      guard,
      signal,
      commandEnterDelayMs,
      onSubmitted,
      beforeEnter,
      messageWriteGuard,
    );
}
