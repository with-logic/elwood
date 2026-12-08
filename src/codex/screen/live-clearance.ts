/** Live native cursor, text, and title prove Codex trust clearance (C-TRUST-01, C-CODEX-29). */

import type { TrustClearance } from "../../core/trust/clearance.ts";
import { ptyDrawnCols, settledCursorVisible, settledLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { codexComposerRowsClearance } from "./clearance.ts";
import { codexWorkingTitle } from "./working.ts";

/**
 * A Codex clearance, and the width of the terminal that drew the frames it judges when it
 * reads a live one. Codex 0.174's rule beneath an unconfigured composer counts only at that
 * width (C-CODEX-29); a static clearance has none.
 */
export type CodexClearance = TrustClearance & { readonly cols?: () => number };

/** All reads are synchronous and require the latest received render to be complete. */
export function liveCodexClearance(
  readTerminal: () => ElwoodTerminal,
): TrustClearance & { readonly cols: () => number } {
  let previous: TerminalSnapshot | undefined;
  let classification = false;
  const clearance: TrustClearance = (text) => {
    const terminal = readTerminal();
    if (codexWorkingTitle.test(terminal.title)) return false;
    const frame = settledLiveSnapshot(terminal);
    // Native input follows the two-cell "› " or "» " prefix (zero-based column 2).
    if (
      frame === undefined ||
      !settledCursorVisible(terminal.xterm) ||
      frame.text !== text ||
      frame.cursorX !== 2
    )
      return false;
    // The cursor and snapshot rows both start at the live buffer's base.
    if (frame !== previous) {
      classification = codexComposerRowsClearance(frame.lines, {
        cursorRow: frame.cursorY,
        cols: frame.cols,
      });
      previous = frame;
    }
    return classification;
  };
  return Object.assign(clearance, { cols: () => ptyDrawnCols(readTerminal()) });
}
