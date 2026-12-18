/** Native staged composer evidence and idle draft recovery (PRD §5.3, C-API-31). */
import { settledCursorVisible, settledLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { type FrameFactReader, readScreenFacts, type ScreenFactTable } from "../screen-facts.ts";

/** An adapter's own caret, accepted while the hardware cursor is hidden (PRD §5.4). */
export type DrawnCaret = (terminal: ElwoodTerminal, frame: TerminalSnapshot) => boolean;

export function readStagedComposer(
  terminal: ElwoodTerminal,
  matchesEmptyInput: (rows: readonly string[], cursorRow: number) => boolean,
  table: ScreenFactTable,
  emptyRow: string,
  drawnCaret?: DrawnCaret,
): string | undefined {
  return readStagedComposerFrame(
    readCandidateComposerFrame(terminal, table, false, undefined, drawnCaret),
    matchesEmptyInput,
    emptyRow,
  );
}

/** Read staged text from settled candidate rows and verify composer geometry. */
export function readStagedComposerFrame(
  current: ReturnType<typeof readCandidateComposerFrame>,
  matchesEmptyInput: (rows: readonly string[], cursorRow: number) => boolean,
  emptyRow: string,
): string | undefined {
  if (!current) return undefined;
  const { frame, cursorRow } = current;
  // Placeholder-shaped input remains ambiguous even with a stale advanced cursor.
  if (matchesEmptyInput(frame.lines, cursorRow)) return undefined;
  const rows = frame.lines.slice(0, cursorRow + 1);
  const start = rows.findLastIndex(
    (row) => row.startsWith(emptyRow.charAt(0)) && /^[ \u00a0]$/.test(row.charAt(1)),
  );
  if (start < 0 || !rows.slice(start + 1).every((row) => row.startsWith("  "))) return undefined;
  // A wrapped/multiline Codex draft continues with two-space indentation. Replace
  // only the cursor-owned draft region; transcript and unknown overlays remain.
  const normalized = [
    ...frame.lines.slice(0, start),
    emptyRow,
    ...frame.lines.slice(cursorRow + 1),
  ];
  return matchesEmptyInput(normalized, start) ? rows.slice(start).join("\n") : undefined;
}

/** A whitespace draft is visible only through its advanced caret on the live prompt row. */
export function readStagedWhitespace(
  current: ReturnType<typeof readCandidateComposerFrame>,
  matchesEmptyInput: (rows: readonly string[], cursorRow: number) => boolean,
  emptyRow: string,
): boolean {
  if (!current || current.frame.cursorX <= 2) return false;
  const { frame, cursorRow, cursorLine: row } = current;
  if (row.charAt(0) !== emptyRow.charAt(0) || !/^[ \u00a0]*$/.test(row.slice(1))) return false;
  const normalized = [...frame.lines];
  normalized[cursorRow] = emptyRow;
  return matchesEmptyInput(normalized, cursorRow);
}

/**
 * Recovery defaults to idle frames. A target check may read a working frame for
 * native composer geometry, which by itself does not establish payload identity.
 */
export function readCandidateComposerFrame(
  terminal: ElwoodTerminal,
  table: ScreenFactTable,
  acceptWorking = false,
  readFacts?: FrameFactReader,
  drawnCaret?: DrawnCaret,
) {
  const frame = settledLiveSnapshot(terminal);
  // The native caret prefix occupies two cells; staged text/chips advance beyond them.
  if (!frame || frame.cursorX < 2) return undefined;
  if (!(settledCursorVisible(terminal.xterm) || drawnCaret?.(terminal, frame))) return undefined;
  const rendered = { text: frame.text, title: terminal.title };
  const { facts } = readFacts ? readFacts(rendered) : readScreenFacts(table, rendered);
  if (facts.blocking_prompt_visible || (!acceptWorking && facts.working_visible)) return undefined;
  const cursorRow = frame.cursorY;
  // The live snapshot has xterm's actual row count, which bounds cursorY.
  return { frame, cursorRow, cursorLine: frame.lines[cursorRow]! };
}
