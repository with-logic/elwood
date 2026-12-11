/** Recognize a single raw Escape targeted at a native Claude dialog (C-API-56). */
import type { CaptureModalEscape } from "../../core/input/clear-ack.ts";
import { readScreenFacts } from "../../core/screen-facts.ts";
import { captureNativePaintGeneration, settledPtySnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { claudeScreenFactTable } from "../screen-table.ts";
import { claudeEmptyInputFrame } from "./empty-input.ts";

// Permission and offer menus place their dismissal hint within six rows of the options.
const dismissalHintRows = 6;

/** Verify the Escape target and capture a predicate for a later native repaint. */
export function captureClaudeModalEscapeRepaint(
  terminal: ElwoodTerminal,
  input: string | Uint8Array,
): (() => boolean) | undefined {
  const singleEscape =
    typeof input === "string" ? input === "\x1b" : input.length === 1 && input[0] === 27;
  if (!singleEscape) return undefined;
  const frame = settledPtySnapshot(terminal);
  if (!frame) return undefined;
  const { facts } = readScreenFacts(claudeScreenFactTable, {
    text: frame.text,
    title: terminal.title,
  });
  const currentRow = frame.lines[frame.cursorY]!;
  const inOptions = /^\s+(?:❯\s*)?\d+\.\s+\S/u.test(currentRow);
  const hasDismissalHint = frame.lines
    .slice(frame.cursorY + 1, frame.cursorY + 1 + dismissalHintRows)
    .some((row) => /\bEsc to cancel\b/i.test(row));
  if (!(facts.blocking_prompt_visible && inOptions && hasDismissalHint)) return undefined;
  const freshNativePaint = captureNativePaintGeneration(terminal);
  return () => freshNativePaint() !== undefined;
}

/** Cleanup needs a native repaint that proves the composer is empty. */
export function createClaudeModalEscapeClearanceCapture(
  terminal: ElwoodTerminal,
): CaptureModalEscape {
  return (input) => {
    const repainted = captureClaudeModalEscapeRepaint(terminal, input);
    return repainted && (() => repainted() && claudeEmptyInputFrame(terminal) !== undefined);
  };
}
