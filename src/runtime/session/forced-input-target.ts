/** A forced prompt can use an unfamiliar native text input surface (C-API-78). */
import { settledCursorVisible } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";

/** Require visible native input and bracketed paste. Only verified composer evidence clears a denylist hold. */
export function bindForcedInputTarget(
  terminal: ElwoodTerminal,
  blocksForcedInput: (text: string) => boolean,
): (frame: TerminalSnapshot | undefined, composerTargetRecognized: boolean) => boolean {
  let denylistedScreenHeld = false;
  return (frame, composerTargetRecognized) => {
    if (!frame) return false;
    // An unfamiliar repaint alone does not prove an actionable screen closed.
    denylistedScreenHeld =
      !composerTargetRecognized && (denylistedScreenHeld || blocksForcedInput(frame.text));
    return (
      !denylistedScreenHeld &&
      terminal.xterm.modes.bracketedPasteMode &&
      settledCursorVisible(terminal.xterm)
    );
  };
}
