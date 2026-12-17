/** Enter can release a pending draft before the next PTY paint (PRD §5.3, C-API-76). */
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { stagedInputText } from "./session-input.ts";

/** Both the target and the adapter cache evidence for one frame and its pending paste. */
export function trackInputFrame(terminal: ElwoodTerminal) {
  let previousFrame: TerminalSnapshot | undefined;
  let previousText: string | undefined;
  return (frame: TerminalSnapshot | undefined) => {
    const text = stagedInputText(terminal);
    if (frame === previousFrame && text === previousText) return false;
    previousFrame = frame;
    previousText = text;
    return true;
  };
}
