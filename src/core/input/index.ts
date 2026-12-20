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
import { requestComposerCleanup, submittedComposer } from "./composer-cleanup.ts";
import { bracketedPasteEnd, bracketedPasteStart } from "./constants.ts";
import {
  bindPasteDispatch,
  preparePasteRecoveryRevocation,
  prepareQueueDraft,
  recordPasteDispatch,
  writeSubmittingKey,
} from "./paste-dispatch.ts";
import { type BeforePasteEnter, type PasteGuard, preparePasteMode } from "./paste-guard.ts";
import { preparePasteNudges, prepareStagedObserver } from "./paste-nudge.ts";
import { sanitizePasteText } from "./sanitize.ts";
import { prepareUncheckedDraftRecovery } from "./unchecked-draft-recovery.ts";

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
 * follows after a settle delay; a native submit hook revokes bounded recovery Enters.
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
      prepared.queue = prepareQueueDraft(guard, mode, draft);
      const guidance = mode === "guidance";
      const recovery = guard?.captureRecovery?.(guidance, mode === "unchecked_prompt");
      const priorEmptyFrame = guard?.emptyFrame?.();
      const retry = prepareUncheckedDraftRecovery(
        terminal,
        guard,
        mode,
        draft,
        priorEmptyFrame,
        recovery,
      );
      const observe = guard?.observePaste?.(payload, priorEmptyFrame, guidance, prepared);
      const { writePaste, writeRecoveryEnter, writeFirstEnter } = bindPasteDispatch(
        terminal,
        observe,
        guard?.forwardFirstEnter,
        guidance,
        prepared,
        signal,
      );
      // Unchecked prompts skip ordinary nudges. Force needs a verified starting composer for retries.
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
      prepared.attemptRecoveryEnter = retry?.bind(rawInputSignal);
      if (retry && draft === payload) prepared.recoveryDraftMarker = retry.marker;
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
  const trackRawInput = Boolean(
    awaitInputConsumption || prepared.workingDraft || prepared.queue || messageWriteGuard,
  );
  try {
    await waitForInput(settleDelayMs, signal);
    const entering = trackRawInput ? nudgeSignal : signal;
    await writeSubmittingKey(
      terminal,
      guard,
      prepared,
      entering,
      () => {
        nudges?.beforeEnter();
        guard?.beforeEnter?.();
        beforeEnter?.(payload, prepared);
        return writeFirstEnter();
      },
      messageWriteGuard,
    );
    recordPasteDispatch(terminal, prepared, awaitInputConsumption, nudges?.enteredInputConsumed);
    onSubmitted?.();
    if (awaitInputConsumption) {
      if (!(await nudges?.awaitEmptyInput()))
        throw elwoodError("wait_timeout", "Turn input remained staged after submission attempts.");
      throwIfInputAborted(nudgeSignal);
    }
    if (awaitInputConsumption) submittedComposer(terminal);
    else if (!prepared.queuedDraft) nudges?.start();
  } catch (error) {
    if (trackRawInput || signal?.aborted) await requestComposerCleanup(terminal, guard?.blocked);
    throw trackRawInput ? submissionError(error) : error;
  } finally {
    if (prepared.workingDraft) prepared.workingDraft.awaitingEnter = false;
  }
}
export function writeQueuedInput(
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
  if (mode === "command") return writeCommand(terminal, input, enterDelayMs, guard, signal);
  return writePastedPrompt(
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
}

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
