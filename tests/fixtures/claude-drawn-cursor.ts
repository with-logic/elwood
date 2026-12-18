/** Captured Claude 2.1.341 composers repainted with Claude's drawn input cursor (PRD §5.4). */
import { type NativeFrame, nativeFrameOutput, readNativeInputFrame } from "./native-input-frame.ts";

type StagedDraftCapture = "empty" | "one-line" | "three-lines";

export function stagedDraftFrame(name: StagedDraftCapture) {
  return readNativeInputFrame(
    new URL(`./claude-2.1.341/staged-draft/${name}.json`, import.meta.url),
  );
}

export type DrawnWorkingComposerCapture =
  | "working-empty"
  | "one-line"
  | "wrapped"
  | "queued-messages";

/** Captured Claude 2.1.341 composers while a turn runs (`claude-2.1.341/working-composer/`). */
export function drawnWorkingComposerFrame(name: DrawnWorkingComposerCapture) {
  return readNativeInputFrame(
    new URL(`./claude-2.1.341/working-composer/${name}.json`, import.meta.url),
  );
}

/** Claude's drawn input cursor: one reverse-video space. */
export const drawnCursor = "\u001b[7m \u001b[27m";
/** Claude 2.1.341's input cursor over its queued-messages placeholder: the reverse-video `P`. */
export const drawnPlaceholderCursor = "\u001b[7mP\u001b[27m";

/**
 * Repaint `frame`, then paint `cursor` at its hidden cursor position and return the cursor there.
 * Captures store text only, so they lose the drawn cell's reverse video, and trimming trailing
 * spaces also drops a drawn space.
 */
export function drawnCursorOutput(frame: NativeFrame, cursor = drawnCursor): string {
  const position = `\u001b[${frame.cursorY + 1};${frame.cursorX + 1}H`;
  return `${nativeFrameOutput(frame)}${position}${cursor}${position}`;
}
