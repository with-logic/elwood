/** Keep the first physical Enter separate from paste and recovery writes (C-API-31). */
import type { InputTerminal } from "./abort.ts";
import type { PasteDispatch, PasteGuard, PreparedPaste } from "./paste-guard.ts";

export function bindPasteDispatch(
  terminal: InputTerminal,
  observe: PasteDispatch | undefined,
  forwardFirstEnter: PasteGuard["forwardFirstEnter"],
  guidance: boolean,
  prepared: PreparedPaste,
) {
  const sendEnter = () => terminal.sendInput("\r");
  const write = (data: string, dispatch = () => terminal.sendInput(data)) =>
    observe ? observe(data, dispatch) : dispatch();
  return {
    write,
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
