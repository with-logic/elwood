/** Keep the first physical Enter separate from paste and recovery writes (C-API-31). */
import type { MessageWriteGuard } from "../control-queue/types.ts";
import { type InputTerminal, throwIfInputAborted } from "./abort.ts";
import { stageComposer } from "./composer-cleanup.ts";
import type { PasteDispatch, PasteGuard, PreparedPaste } from "./paste-guard.ts";
import { noteSubmissionWrite } from "./submission-writes.ts";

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
  const sendEnter = () => {
    throwIfInputAborted(signal);
    noteSubmissionWrite(signal, "submitted");
    return terminal.sendInput("\r");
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
    writeRecoveryEnter: () => write("\r", sendEnter),
    /** Dispatch the submitting Enter through the session’s identity boundary. */
    writeFirstEnter: () =>
      write(
        "\r",
        forwardFirstEnter ? () => forwardFirstEnter(sendEnter, guidance, prepared) : sendEnter,
      ),
  };
}
