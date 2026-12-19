/**
 * Read Claude's native input cursor from a settled composer frame, and its drawn input cursor
 * (PRD §5.4, C-TRUST-01, C-API-71, C-API-76).
 */
import { settledCursorVisible, settledLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";

/** Zero-based input position after Claude's two-cell "❯ " composer prefix. */
export const claudeComposerInputColumn = 2;

const queuedMessagesPlaceholder = "Press up to edit queued messages";
/** Claude's composer row while messages it queued during a turn wait to run (C-API-71). */
export const claudeQueuedMessagesText = String.raw`❯\s+${queuedMessagesPlaceholder}`;
const queuedMessagesRow = new RegExp(`^${claudeQueuedMessagesText}$`);
const retryPlaceholder = "Send a message to try again";
export const claudeIdlePlaceholder = String.raw`(?:Try "[^"\n]+"|${retryPlaceholder})`;
const idlePlaceholderRow = new RegExp(`^❯[ \\t ]${claudeIdlePlaceholder}$`);

/** The caller verifies the composer around this cursor in the returned live frame. */
export function readClaudeInputCursor(
  terminal: ElwoodTerminal,
): { readonly frame: TerminalSnapshot; readonly kind: "hardware" | "software" } | undefined {
  const frame = settledLiveSnapshot(terminal);
  if (!frame || frame.cursorX !== claudeComposerInputColumn) return undefined;
  // The live snapshot has xterm's actual row count, which bounds cursorY.
  const row = frame.lines[frame.cursorY]!.trimEnd();
  const hardware = settledCursorVisible(terminal.xterm);
  if (hardware && !row.endsWith(retryPlaceholder)) return { frame, kind: "hardware" };
  if (idlePlaceholderRow.test(row)) {
    return dimPlaceholderTail(terminal, frame, row.length) &&
      (hardware || claudeDrawnPlaceholderCursor(terminal, frame, row[frame.cursorX]!))
      ? { frame, kind: hardware ? "hardware" : "software" }
      : undefined;
  }
  const drawn =
    row === "❯"
      ? claudeDrawnInputCursor(terminal, frame)
      : queuedMessagesRow.test(row) && claudeDrawnPlaceholderCursor(terminal, frame, "P");
  return drawn ? { frame, kind: "software" } : undefined;
}

/**
 * Claude 2.1.341 draws its input cursor over the queued-messages placeholder as that
 * placeholder's first letter in reverse video, not as a space (PRD §5.4).
 */
function claudeDrawnPlaceholderCursor(
  terminal: ElwoodTerminal,
  frame: TerminalSnapshot,
  first: string,
): boolean {
  const buffer = terminal.xterm.buffer.active;
  const cell = buffer.getLine(buffer.baseY + frame.cursorY)?.getCell(frame.cursorX);
  return cell?.getChars() === first && cell.isInverse() !== 0;
}

function dimPlaceholderTail(
  terminal: ElwoodTerminal,
  frame: TerminalSnapshot,
  end: number,
): boolean {
  const buffer = terminal.xterm.buffer.active;
  const line = buffer.getLine(buffer.baseY + frame.cursorY);
  if (!line) return false;
  for (let x = frame.cursorX + 1; x < end; x++) {
    if (!line.getCell(x)?.isDim()) return false;
  }
  return true;
}

/**
 * Claude can hide the hardware cursor and draw a reverse-video space at its input position
 * instead: 2.1.331 on empty input, and 2.1.341 also after a draft's last character. The caller
 * verifies the composer around it. Only blanks, written or erased, may follow it on its row.
 */
export function claudeDrawnInputCursor(terminal: ElwoodTerminal, frame: TerminalSnapshot): boolean {
  const buffer = terminal.xterm.buffer.active;
  const line = buffer.getLine(buffer.baseY + frame.cursorY);
  const cell = line?.getCell(frame.cursorX);
  return (
    cell?.getChars() === " " &&
    cell.isInverse() !== 0 &&
    line?.translateToString(true, frame.cursorX + 1).trim() === ""
  );
}
