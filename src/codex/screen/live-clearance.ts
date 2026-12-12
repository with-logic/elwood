/** Live native cursor, text, and title prove Codex trust clearance (C-TRUST-01, C-CODEX-29). */

import type { TrustClearance } from "../../core/trust/clearance.ts";
import { ptyDrawnCols, settledCursorVisible, settledLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { codexComposerRowsClearance } from "./clearance.ts";
import { classifyLiveInputComposer } from "./live-input/composer.ts";
import { codexStreamingHintIsLastRow, codexWorkingScreen, codexWorkingTitle } from "./working.ts";

/**
 * A Codex clearance. A session's live clearance also has `cols()`: the width of the terminal
 * that drew Codex's latest output (`ptyDrawnCols`), at which readiness and the update skip judge
 * a frame's text. A static clearance has no `cols`, so it never recognizes Codex 0.174's rule
 * beneath an unconfigured composer, which counts only at that width (C-CODEX-29).
 */
export type CodexClearance = TrustClearance & { readonly cols?: () => number };
/** A session's clearance, which always carries the width. */
export type LiveCodexClearance = TrustClearance & { readonly cols: () => number };

/** A dismissed runtime dialog can expose the titled native composer. */
export function liveCodexAttentionClearance(readTerminal: () => ElwoodTerminal): TrustClearance {
  return liveCodexClearance(
    readTerminal,
    (rows, geometry, terminalTitle) =>
      !(rows.some((row) => codexWorkingScreen.test(row)) || codexStreamingHintIsLastRow(rows)) &&
      classifyLiveInputComposer(rows, geometry, false, terminalTitle) !== undefined,
  );
}

type IdleClassifier = (
  rows: readonly string[],
  geometry: { readonly cursorRow: number; readonly cols: number },
  terminalTitle: string,
) => boolean;

/**
 * All reads are synchronous. The clearance requires the latest received render to be complete
 * and judges that settled snapshot at the width Codex drew it (`cols()`), as readiness does:
 * after a resize Codex has not repainted, its rows keep the old width (C-PTY-09, C-CODEX-29).
 */
export function liveCodexClearance(
  readTerminal: () => ElwoodTerminal,
  classifyIdle: IdleClassifier = codexComposerRowsClearance,
): LiveCodexClearance {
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
      classification = classifyIdle(
        frame.lines,
        {
          cursorRow: frame.cursorY,
          cols: ptyDrawnCols(terminal),
        },
        terminal.title,
      );
      previous = frame;
    }
    return classification;
  };
  return Object.assign(clearance, { cols: () => ptyDrawnCols(readTerminal()) });
}
