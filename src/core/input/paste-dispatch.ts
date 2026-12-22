/** Keep the first physical Enter separate from paste and recovery writes (C-API-31). */
import type { ControlSubmitMode } from "../control-queue/traits.ts";
import type { MessageWriteGuard } from "../control-queue/types.ts";
import { type InputTerminal, throwIfInputAborted, writeWhenSafe } from "./abort.ts";
import { enteredComposer, stageComposer, submittedComposer } from "./composer-cleanup.ts";
import { withDraftDeadline } from "./draft-deadline.ts";
import type { PasteDispatch, PasteGuard, PreparedPaste } from "./paste-guard.ts";
import { noteSubmissionWrite } from "./submission-writes.ts";

export function prepareQueueDraft(
  guard: PasteGuard | undefined,
  mode: ControlSubmitMode,
  draft: string,
): PreparedPaste["queue"] {
  if (mode !== "pasted_input" && mode !== "forced_prompt" && mode !== "unchecked_prompt")
    return undefined;
  return guard?.queuePrompt?.(draft);
}

/** A queued or awaited paste owns its draft until a native repaint clears it. */
export function recordPasteDispatch(
  terminal: InputTerminal,
  prepared: PreparedPaste,
  awaitInputConsumption: boolean,
  consumed?: () => boolean,
) {
  if (prepared.queuedDraft) enteredComposer(terminal);
  else if (awaitInputConsumption) enteredComposer(terminal, consumed);
  else submittedComposer(terminal);
}

/** Require the staged draft at the key boundary, even for an unchecked working prompt. */
export function writeSubmittingKey(
  terminal: InputTerminal,
  guard: PasteGuard | undefined,
  prepared: PreparedPaste,
  signal: AbortSignal | undefined,
  write: () => void | Promise<void>,
  ownership: MessageWriteGuard | undefined,
): Promise<void> {
  const queue = prepared.queue;
  const staged = prepared.workingDraft?.staged;
  const allowed =
    queue || staged || ownership
      ? () => {
          const key = queue?.submissionKey();
          prepared.queuedDraft = key === "\t" ? true : undefined;
          return (
            (!queue || key !== undefined) && ownership?.("enter") !== false && staged?.() !== false
          );
        }
      : undefined;
  const submit = (bounded?: AbortSignal) => writeWhenSafe(terminal, guard, bounded, write, allowed);
  return queue
    ? withDraftDeadline(signal, 5_000, "The pasted Codex draft could not be verified.", submit)
    : submit(signal);
}

/** A recovery attempt is revoked by native clearance or loss of submission authority. */
export function preparePasteRecoveryRevocation(
  prepared: PreparedPaste,
  revoked: (() => boolean) | undefined,
  guard: MessageWriteGuard | undefined,
) {
  return () =>
    prepared.workingDraft?.consumed === true ||
    revoked?.() === true ||
    guard?.("recovery") === false;
}

/** Claim the draft and record the paste stage inside the observed, abort-checked PTY handoff. */
export function bindPasteDispatch(
  terminal: InputTerminal,
  observe: PasteDispatch | undefined,
  forwardFirstEnter: PasteGuard["forwardFirstEnter"],
  guidance: boolean,
  prepared: PreparedPaste,
  signal?: AbortSignal,
) {
  const submit = (key: "\r" | "\t", queue?: NonNullable<PreparedPaste["queue"]>) => {
    throwIfInputAborted(signal);
    noteSubmissionWrite(signal, "submitted");
    prepared.retainedPrompt?.markSubmitted();
    const write = prepared.retainedPrompt
      ? writeRetainedKey(terminal, key)
      : terminal.sendInput(key);
    if (queue) {
      prepared.queuedWriteStarted = true;
      queue.submitted = true;
    }
    return write;
  };
  const write = (data: string, dispatch: () => void | Promise<void>) =>
    observe ? observe(data, dispatch) : dispatch();
  return {
    async writePaste(data: string, payload: string) {
      let rawInputSignal: AbortSignal | undefined;
      await write(data, () => {
        throwIfInputAborted(signal);
        rawInputSignal = stageComposer(terminal, payload, prepared.queue);
        if (prepared.queue) prepared.queue.callerInput = rawInputSignal;
        noteSubmissionWrite(signal, "paste");
        return terminal.sendInput(data);
      });
      return rawInputSignal;
    },
    /** A retry of the same paste consumes no first-Enter authority. */
    writeRecoveryEnter: () => write("\r", () => submit("\r")),
    /** Dispatch the submitting Enter through the session’s identity boundary. */
    writeFirstEnter: () => {
      const queue = prepared.queuedDraft ? prepared.queue : undefined;
      const key = queue ? "\t" : "\r";
      const sendEnter = () => submit(key, queue);
      return write(
        key,
        forwardFirstEnter ? () => forwardFirstEnter(sendEnter, guidance, prepared) : sendEnter,
      );
    },
  };
}

/** A rejected write can leave the draft staged. Only native proof settles a retained send. */
async function writeRetainedKey(terminal: InputTerminal, key: "\r" | "\t"): Promise<void> {
  try {
    await terminal.sendInput(key);
  } catch {
    // Keep the staged draft until the native composer supplies proof for another attempt.
  }
}
