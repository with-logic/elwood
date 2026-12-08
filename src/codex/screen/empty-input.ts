/** Observe an empty Codex input during either idle or active work (PRD §5.3, C-API-56). */
import { emptyInputFrame } from "../../core/input/empty-frame.ts";
import { ptyDrawnCols } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { codexComposerRowsEmpty } from "./clearance.ts";

export function codexEmptyInputFrame(terminal: ElwoodTerminal) {
  return emptyInputFrame(terminal, codexEmptyInputMatcherFor(terminal));
}

/**
 * The empty-input grammar at the width Codex drew its latest output, which a wrapped footer and
 * 0.174's rule are judged by, even after a resize it has not repainted (C-PTY-09, C-CODEX-29).
 */
export function codexEmptyInputMatcherFor(terminal: ElwoodTerminal) {
  return (rows: readonly string[], cursorRow: number): boolean =>
    codexComposerRowsEmpty(rows, { cursorRow, cols: ptyDrawnCols(terminal) });
}
