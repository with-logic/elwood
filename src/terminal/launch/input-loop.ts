/** Observe the CLI's bracketed-paste enable after its launch shell hands off (PRD §5.3, C-API-28). */
import type { Terminal } from "@xterm/headless";
import type { PtyProcess } from "../../pty/types.ts";
import { settledLiveSnapshot } from "../cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../headless.ts";
import type { PtyOutput } from "../pty-output.ts";
import { type RenderCursor, renderCursorOf } from "../render-cursor.ts";
import type { RenderQueue } from "../render-queue.ts";
import { trackLaunchHandoff } from "./handoff.ts";

const cliPasteEnableSeen = new WeakSet<Terminal>();

/** Feed one PTY into the render queue. Install paste-mode observation after the last
 * shell write parses and before CLI output parses. The returned function unsubscribes
 * the PTY listener; xterm owns its parser handlers through terminal disposal. */
export function subscribeLaunchOutput(
  xterm: Terminal,
  pty: PtyProcess,
  cursor: RenderCursor,
  output: PtyOutput,
  renders: RenderQueue,
): () => void {
  const handoff = trackLaunchHandoff(xterm, pty);
  const draw = (data: string) => {
    if (data.length > 0) cursor.receivedPty();
    output.push(data, cursor.repaint.generation);
  };
  const atMarker = (shellTail: string) => {
    draw(shellTail);
    output.flush();
    // A shell and a CLI can set the same mode in the same PTY read. Install the handler
    // between their ordered renders, so a shell mode left on cannot attest the CLI's loop.
    renders.afterPendingWrites(() => {
      const handler = xterm.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
        if (params.includes(2004)) {
          cliPasteEnableSeen.add(xterm);
          handler.dispose();
        }
        return false;
      });
    });
  };
  return pty.onData((received) => draw(handoff.strip(received, atMarker)));
}

/** A native CLI enable was parsed after the shell, and the mode still holds (C-API-28). */
export function inputLoopPasteEnabled(xterm: Terminal): boolean {
  return (
    cliPasteEnableSeen.has(xterm) &&
    renderCursorOf(xterm)?.nativeEvidence.nativeAtCurrentSize === true &&
    xterm.modes.bracketedPasteMode
  );
}

/** A settled native frame, including a CLI repaint at the new size after a resize. */
export function settledInputLoopSnapshot(terminal: ElwoodTerminal): TerminalSnapshot | undefined {
  if (!renderCursorOf(terminal.xterm)?.nativeEvidence.nativeAtCurrentSize) return undefined;
  return settledLiveSnapshot(terminal);
}
