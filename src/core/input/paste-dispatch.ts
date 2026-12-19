/** Keep the first physical Enter separate from paste and recovery writes (C-API-31). */
import type { ControlSubmitMode } from "../control-queue/traits.ts";
import type { MessageWriteGuard } from "../control-queue/types.ts";
import { type InputTerminal, throwIfInputAborted } from "./abort.ts";
import { enteredComposer, stageComposer, submittedComposer } from "./composer-cleanup.ts";
import type { PasteDispatch, PasteGuard, PreparedPaste } from "./paste-guard.ts";
import { noteSubmissionWrite } from "./submission-writes.ts";

export function prepareQueueDraft(
  guard: PasteGuard | undefined,
  mode: ControlSubmitMode,
  draft: string,
  signal?: AbortSignal,
): PreparedPaste["queuedDraft"] {
  if (signal?.aborted) return undefined;
  if (mode !== "pasted_input" && mode !== "forced_prompt" && mode !== "unchecked_prompt")
    return undefined;
  const stillVisible = guard?.queuePrompt?.(draft);
  return stillVisible && { stillVisible };
}

/** A queued or awaited paste owns its draft until a native repaint clears it. */
export function recordPasteDispatch(
  terminal: InputTerminal,
  prepared: PreparedPaste,
  awaitInputConsumption: boolean,
  consumed?: () => boolean,
) {
  if (prepared.queuedDraft)
    enteredComposer(terminal, prepared.queuedDraft.cleared, prepared.queuedDraft.stillVisible);
  else if (awaitInputConsumption) enteredComposer(terminal, consumed);
  else submittedComposer(terminal);
}

/** Combine the draft and message ownership checks, if the write needs either one. */
export function prepareFirstEnterCheck(
  prepared: PreparedPaste,
  guard: MessageWriteGuard | undefined,
) {
  const draft = prepared.workingDraft;
  if (draft === undefined && guard === undefined) return undefined;
  return () => guard?.("enter") !== false && draft?.staged() !== false;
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
  const submit = (key: "\r" | "\t") => {
    throwIfInputAborted(signal);
    noteSubmissionWrite(signal, "submitted");
    return terminal.sendInput(key);
  };
  const write = (data: string, dispatch: () => void | Promise<void>) =>
    observe ? observe(data, dispatch) : dispatch();
  return {
    async writePaste(data: string, payload: string) {
      let rawInputSignal: AbortSignal | undefined;
      await write(data, () => {
        throwIfInputAborted(signal);
        rawInputSignal = stageComposer(terminal, payload);
        noteSubmissionWrite(signal, "paste");
        return terminal.sendInput(data);
      });
      return rawInputSignal;
    },
    /** A retry of the same paste consumes no first-Enter authority. */
    writeRecoveryEnter: () => write("\r", () => submit("\r")),
    /** Dispatch the submitting Enter through the session’s identity boundary. */
    writeFirstEnter: () => {
      const key = prepared.queuedDraft ? "\t" : "\r";
      const sendEnter = () => submit(key);
      return write(
        key,
        forwardFirstEnter ? () => forwardFirstEnter(sendEnter, guidance, prepared) : sendEnter,
      );
    },
  };
}
