/** Live native cursor, text, and title prove Codex trust clearance (C-TRUST-01, C-CODEX-29). */

import type { TrustClearance } from "../../core/trust/clearance.ts";
import { ptyDrawnCols, settledCursorVisible, settledLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { codexComposerRowsClearance } from "./clearance.ts";
import { codexWorkingTitle } from "./working.ts";

/**
 * A Codex clearance, and, when it reads a live terminal, the width of the terminal that drew
 * Codex's latest output (`ptyDrawnCols`). Readiness judges a frame's text at that width, and
 * the update skip does too: Codex 0.174's rule beneath an unconfigured composer counts only at
 * it (C-CODEX-29). A static clearance has no width, so that check fails closed.
 */
export type CodexClearance = TrustClearance & { readonly cols?: () => number };
/** A session's clearance, which always carries the width. */
export type LiveCodexClearance = TrustClearance & { readonly cols: () => number };

/**
 * All reads are synchronous. The clearance requires the latest received render to be complete
 * and judges that settled snapshot at its own width; `cols()` reads the drawn width directly.
 */
export function liveCodexClearance(readTerminal: () => ElwoodTerminal): LiveCodexClearance {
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
