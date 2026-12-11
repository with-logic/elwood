/** Keep the first physical Enter separate from paste and recovery writes (C-API-31). */
import type { InputTerminal } from "./abort.ts";
import type { PasteDispatch, PasteDraftLease, PasteEnterPhase, PasteGuard } from "./paste-guard.ts";

export function bindPasteDispatch(
  terminal: InputTerminal,
  observe: PasteDispatch | undefined,
  forwardPasteEnter: PasteGuard["forwardPasteEnter"],
  guidance: boolean,
  verify?: PasteDraftLease["verify"],
) {
  const write = (data: string, dispatch = () => terminal.sendInput(data)) =>
    observe ? observe(data, dispatch) : dispatch();
  const enter = (phase: PasteEnterPhase, prepare?: () => void) => {
    // Codex's observer can read the prepared prompt digest before it forwards Enter.
    // A Claude draft refusal must precede marking the native attempt.
    if (!verify) prepare?.();
    const dispatch = () => {
      if (verify) prepare?.();
      return terminal.sendInput("\r");
    };
    return write("\r", () =>
      forwardPasteEnter
        ? forwardPasteEnter(dispatch, { phase, guidance, ...(verify && { verify }) })
        : dispatch(),
    );
  };
  return {
    write,
    writeRecoveryEnter: (prepare: () => void) => enter("recovery", prepare),
    writeFirstEnter: (prepare: () => void) => enter("first", prepare),
  };
}
