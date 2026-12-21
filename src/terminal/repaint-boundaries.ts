/** Observe a viewport before xterm processes an erase or ends synchronized output (§4.1). */
import type { XtermTerminal } from "./headless.ts";

const synchronizedOutputMode = 2026;

export function onBeforeRepaintBoundary(
  terminal: XtermTerminal,
  observe: (boundary: "erase" | "end-sync") => void,
): () => void {
  const erase = terminal.parser.registerCsiHandler({ final: "J" }, () => {
    observe("erase");
    return false;
  });
  const endSync = terminal.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
    if (params.includes(synchronizedOutputMode)) observe("end-sync");
    return false;
  });
  return () => {
    erase.dispose();
    endSync.dispose();
  };
}
