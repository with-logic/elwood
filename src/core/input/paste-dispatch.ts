/** Keep the first physical Enter separate from paste and recovery writes (C-API-31). */
import type { ControlSubmitMode } from "../control-queue/traits.ts";
import type { MessageWriteGuard } from "../control-queue/types.ts";
import { type InputTerminal, throwIfInputAborted, writeWhenSafe } from "./abort.ts";
import { stageComposer } from "./composer-cleanup.ts";
import { withDraftDeadline } from "./draft-deadline.ts";
import type {
  ExplicitDraftPaint,
  PasteDispatch,
  PasteGuard,
  PreparedPaste,
} from "./paste-guard.ts";
import { noteSubmissionWrite } from "./submission-writes.ts";

export function captureExplicitDraft(
  guard: PasteGuard | undefined,
  mode: ControlSubmitMode,
  payload: string,
) {
  if (mode !== "pasted_input" && mode !== "forced_prompt" && mode !== "unchecked_prompt")
    return undefined;
  return guard?.prepareExplicitDraft?.(payload);
}

/** Recheck the draft and caller's ownership at the physical Enter boundary. */
export function writeSubmittingEnter(
  terminal: InputTerminal,
  guard: PasteGuard | undefined,
  prepared: PreparedPaste,
  signal: AbortSignal | undefined,
  write: () => void | Promise<void>,
  ownership: MessageWriteGuard | undefined,
  explicitDraft: ExplicitDraftPaint | undefined,
  explicitSignal: AbortSignal | undefined,
): Promise<void> {
  const staged = prepared.workingDraft?.staged;
  const allowed =
    explicitDraft || staged || ownership
      ? () =>
          explicitDraft?.stillVisible() !== false &&
          staged?.() !== false &&
          ownership?.("enter") !== false
      : undefined;
  const submit = (bounded?: AbortSignal) => writeWhenSafe(terminal, guard, bounded, write, allowed);
  return explicitDraft
    ? withDraftDeadline(
        explicitSignal,
        5_000,
        "The pasted Codex draft could not be verified.",
        submit,
      )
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
  explicitDraft?: ExplicitDraftPaint,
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
        rawInputSignal = stageComposer(terminal, payload, explicitDraft);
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
