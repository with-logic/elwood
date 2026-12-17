/** Shared PTY input submission helpers for adapter sessions (PRD §5.3, C-API-31/80). */
import type { ControlSubmitMode } from "../control-queue/index.ts";
import type { ControlSubmitter, MessageWriteGuard } from "../control-queue/types.ts";
import { elwoodError } from "../errors.ts";
import {
  type InputTerminal,
  submissionError,
  throwIfInputAborted,
  waitForInput,
  writeWhenSafe,
} from "./abort.ts";
import { writeCommand } from "./command.ts";
import { enteredComposer, requestComposerCleanup, submittedComposer } from "./composer-cleanup.ts";
import { bracketedPasteEnd, bracketedPasteStart } from "./constants.ts";
import {
  bindPasteDispatch,
  prepareFirstEnterCheck,
  preparePasteRecoveryRevocation,
} from "./paste-dispatch.ts";
import { type BeforePasteEnter, type PasteGuard, preparePasteMode } from "./paste-guard.ts";
import { preparePasteNudges, prepareStagedObserver } from "./paste-nudge.ts";
import { sanitizePasteText } from "./sanitize.ts";

export type { NativeComposerInput, PasteGuard } from "./paste-guard.ts";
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
 * The TUIs ingest bracketed pastes asynchronously; an Enter concatenated into
 * the same PTY write races that ingestion and can be dropped, leaving the prompt
 * staged but never submitted (long personas hit this reliably). The Enter
 * follows after a settle delay; bounded re-Enters require staged content.
 * An authenticated UserPromptSubmit hook permanently revokes recovery, including when textless.
 *
 * Blocking dialogs hold the paste and all Enter attempts until they clear (C-API-37).
 * Ordinary sends release composer ownership on Enter while recovery runs in the
 * background. Awaited input retains ownership until a fresh empty frame. Raw input
 * revokes recovery and cleanup, and cancels an Enter that requires draft evidence.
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
  const prepared = preparePasteMode(mode);
  const awaitInputConsumption = mode === "awaited_input";
  const { payload, nudges, nudgeSignal, writeFirstEnter } = await writeWhenSafe(
    terminal,
    guard?.blockedForPaste ? { blocked: guard.blockedForPaste } : guard,
    signal,
    async () => {
      // Keep caller text inside bracketed paste, including embedded end sentinels (§5.3).
      const payload = sanitizePasteText(prompt);
      const draft = guard?.draftText?.(payload) ?? payload;
      prepared.workingDraft = guard?.preparePaste?.(draft, mode);
      const guidance = mode === "guidance";
      const recovery = guard?.captureRecovery?.(guidance);
      const priorEmptyFrame = guard?.emptyFrame?.();
      const observe = guard?.observePaste?.(payload, priorEmptyFrame, guidance, prepared);
      const { writePaste, writeRecoveryEnter, writeFirstEnter } = bindPasteDispatch(
        terminal,
        observe,
        guard?.forwardFirstEnter,
        guidance,
        prepared,
        signal,
      );
      // An unchecked submission gets one Enter. Force needs a verified starting composer for retries.
      const recoveryGuard =
        mode === "unchecked_prompt" ||
        (prepared.hasInputTargetOverride && priorEmptyFrame === undefined)
          ? undefined
          : guard;
      const staged = recoveryGuard && prepareStagedObserver(recoveryGuard, draft);
      const rawInputSignal = await writePaste(
        `${bracketedPasteStart}${payload}${bracketedPasteEnd}`,
        draft,
      );
      const nudgeSignal =
        rawInputSignal && signal
          ? AbortSignal.any([rawInputSignal, signal])
          : (rawInputSignal ?? signal);
      const nudges = preparePasteNudges(
        terminal,
        recoveryGuard,
        draft,
        nudgeSignal,
        nudgeDelayMs,
        priorEmptyFrame,
        preparePasteRecoveryRevocation(prepared, recovery?.revoked, messageWriteGuard),
        writeRecoveryEnter,
        staged,
      );
      return { payload, nudges, nudgeSignal, writeFirstEnter };
    },
    messageWriteGuard && (() => messageWriteGuard("paste")),
  );
  if (prepared.workingDraft) prepared.workingDraft.awaitingEnter = true;
  const trackRawInput = awaitInputConsumption || !!prepared.workingDraft || !!messageWriteGuard;
  try {
    await waitForInput(settleDelayMs, signal);
    // A blocking dialog holds Enter, and raw input revokes guarded drafts even while held.
    const entering = trackRawInput ? nudgeSignal : signal;
    await writeWhenSafe(
      terminal,
      guard,
      entering,
      () => {
        nudges?.beforeEnter();
        guard?.beforeEnter?.();
        beforeEnter?.(payload, prepared);
        return writeFirstEnter();
      },
      prepareFirstEnterCheck(prepared, messageWriteGuard),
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
    if (trackRawInput || signal?.aborted) await requestComposerCleanup(terminal, guard?.blocked);
    throw trackRawInput ? submissionError(error) : error;
  } finally {
    if (prepared.workingDraft) prepared.workingDraft.awaitingEnter = false;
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
    // Hold the queue slot through the submitting Enter.
    pasted_input: pasted("pasted_input"),
    forced_prompt: pasted("forced_prompt"),
    unchecked_prompt: pasted("unchecked_prompt"),
    raw_message: pasted("raw_message"),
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
