/** A forced prompt can use an unfamiliar native text input surface (C-API-78). */
import { settledCursorVisible } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";

export function bindForcedInputTarget(
  terminal: ElwoodTerminal,
  isActionable: (text: string) => boolean,
): (frame: TerminalSnapshot | undefined, recognized: boolean) => boolean {
  let actionableScreen = false;
  return (frame, recognized) => {
    if (!frame) return false;
    // An unfamiliar repaint alone does not prove an actionable screen closed.
    actionableScreen = !recognized && (actionableScreen || isActionable(frame.text));
    return (
      !actionableScreen &&
      terminal.xterm.modes.bracketedPasteMode &&
      settledCursorVisible(terminal.xterm)
    );
  };
}
