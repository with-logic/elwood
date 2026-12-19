/** Recognize a single raw Escape targeted at a native Claude dialog (C-API-56). */
import type { CaptureModalEscape } from "../../core/input/clear-ack.ts";
import { isSingleEscape } from "../../core/input/single-escape.ts";
import { readScreenFacts } from "../../core/screen-facts.ts";
import { captureNativePaintGeneration, settledPtySnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { claudeScreenFactTable } from "../screen-table.ts";
import { claudeEmptyInputFrame } from "./empty-input.ts";

// Permission and offer menus place their dismissal hint within six rows of the options.
const dismissalHintRows = 6;

export function createClaudeModalEscapeCapture(terminal: ElwoodTerminal): CaptureModalEscape {
  return (input) => {
    if (!isSingleEscape(input)) return undefined;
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
    return {
      isCleared: () =>
        freshNativePaint() !== undefined && claudeEmptyInputFrame(terminal) !== undefined,
    };
  };
}
