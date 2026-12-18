/** Captured Claude 2.1.341 composers repainted with Claude's drawn caret (PRD §5.4). */
import { type NativeFrame, nativeFrameOutput, readNativeInputFrame } from "./native-input-frame.ts";

export type StagedDraftCapture = "empty" | "one-line" | "three-lines";

export function stagedDraftFrame(name: StagedDraftCapture) {
  return readNativeInputFrame(
    new URL(`./claude-2.1.341/staged-draft/${name}.json`, import.meta.url),
  );
}

/** Claude's drawn caret: one reverse-video space. */
export const drawnCaret = "\u001b[7m \u001b[27m";

/**
 * Repaint `frame`, then paint `caret` at its hidden cursor and return the cursor there.
 * The captures dropped the drawn cell with their trailing spaces.
 */
export function drawnCaretOutput(frame: NativeFrame, caret = drawnCaret): string {
  const cursor = `\u001b[${frame.cursorY + 1};${frame.cursorX + 1}H`;
  return `${nativeFrameOutput(frame)}${cursor}${caret}${cursor}`;
}
