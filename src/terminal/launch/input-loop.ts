/** Observe bracketed-paste mode in PTY output after the launch handoff (PRD §5.3, C-API-28). */
import type { Terminal } from "@xterm/headless";
import type { PtyProcess } from "../../pty/types.ts";
import { settledLiveSnapshot } from "../cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../headless.ts";
import type { PtyOutput } from "../pty-output.ts";
import { type RenderCursor, renderCursorOf } from "../render-cursor.ts";
import type { RenderQueue } from "../render-queue.ts";
import { trackLaunchHandoff } from "./handoff.ts";

const postHandoffPasteEnableSeen = new WeakSet<Terminal>();

/** Feed one PTY into the render queue. Install paste-mode observation after pre-marker
 * output parses and before post-handoff output parses. The returned function unsubscribes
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
    output.push(data, {
      resizeGeneration: cursor.repaint.generation,
      arrivalSequence: cursor.arrival,
    });
  };
  const atMarker = (preMarkerOutput: string) => {
    draw(preMarkerOutput);
    output.flush();
    // A single PTY read can set the mode on both sides of the marker. Install the handler
    // between their ordered renders so only a post-handoff enable counts.
    renders.afterPendingWrites(() => {
      const handler = xterm.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
        if (params.includes(2004)) {
          postHandoffPasteEnableSeen.add(xterm);
          handler.dispose();
        }
        return false;
      });
    });
  };
  return pty.onData((received) => draw(handoff.strip(received, atMarker)));
}

/** A post-handoff PTY enable was parsed and the mode still holds (C-API-28). */
export function inputLoopPasteEnabled(xterm: Terminal): boolean {
  return (
    postHandoffPasteEnableSeen.has(xterm) &&
    renderCursorOf(xterm)?.nativeEvidence.nativeAtCurrentSize === true &&
    xterm.modes.bracketedPasteMode
  );
}

/** A settled native frame, including a CLI repaint at the new size after a resize. */
export function settledInputLoopSnapshot(terminal: ElwoodTerminal): TerminalSnapshot | undefined {
  if (!renderCursorOf(terminal.xterm)?.nativeEvidence.nativeAtCurrentSize) return undefined;
  return settledLiveSnapshot(terminal);
}
