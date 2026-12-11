/**
 * Shared PTY input submission helpers for adapter sessions.
 * Implements PRD §5.3 prompt and command submission semantics (C-API-31).
 */

import type { ControlSubmitMode } from "../control-queue/index.ts";
import type { ControlSubmitter, MessageWriteGuard } from "../control-queue/types.ts";
import { type InputTerminal, submissionError, waitForInput, writeWhenSafe } from "./abort.ts";
import { writeCommand } from "./command.ts";
import { requestComposerCleanup, stageComposer } from "./composer-cleanup.ts";
import { retainUnverifiedDraft } from "./composer-owner.ts";
import { bracketedPasteEnd, bracketedPasteStart } from "./constants.ts";
import { bindPasteDispatch, observeDraftHold } from "./paste-dispatch.ts";
import type { BeforePasteEnter, PasteGuard, PreparedPaste } from "./paste-guard.ts";
import { preparePasteNudges, settlePastedPrompt } from "./paste-nudge.ts";
import { sanitizePasteText } from "./sanitize.ts";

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

/** Stage a bracketed paste and route its initial and recovery Enters through one dispatcher. */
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
  const { payload, nudges, nudgeSignal, writeFirstEnter, lease } = await writeWhenSafe(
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
      const lease = guard?.captureDraft?.(payload);
      const { write, writeRecoveryEnter, writeFirstEnter } = bindPasteDispatch(
        terminal,
        observe,
        guard?.forwardPasteEnter,
        guidance,
        lease?.verify,
      );
      const staged = stageComposer(terminal, payload);
      const rawInputSignal = lease?.signal ?? staged;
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
        writeRecoveryEnter,
      );
      try {
        await write(`${bracketedPasteStart}${payload}${bracketedPasteEnd}`);
      } catch (error) {
        lease?.dispose();
        throw error;
      }
      return { payload, nudges, nudgeSignal, writeFirstEnter, lease };
    },
    messageWriteGuard && (() => messageWriteGuard("paste")),
  );
  try {
    await waitForInput(settleDelayMs, signal);
    const entering = trackRawInput || lease ? nudgeSignal : signal;
    await writeWhenSafe(
      terminal,
      observeDraftHold(guard, lease),
      entering,
      () =>
        writeFirstEnter(() => {
          nudges?.beforeEnter();
          guard?.beforeEnter?.();
          beforeEnter?.(payload, prepared);
        }),
      messageWriteGuard &&
        (() => {
          const allowed = messageWriteGuard("enter");
          if (!allowed) lease?.hold();
          return allowed;
        }),
    );
    await settlePastedPrompt(
      terminal,
      awaitInputConsumption,
      nudges,
      nudgeSignal,
      lease,
      onSubmitted,
    );
  } catch (error) {
    if (lease?.signal.aborted) retainUnverifiedDraft(terminal, lease.cleared);
    lease?.dispose();
    if (trackRawInput || lease || signal?.aborted)
      await requestComposerCleanup(terminal, guard?.blocked);
    throw trackRawInput || lease ? submissionError(error) : error;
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
