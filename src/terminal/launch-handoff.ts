/**
 * Reading the launch shell's handoff from a session's PTY output (PRD §4.2, §5.3, C-PTY-10,
 * C-API-76). Each reader of that output, its terminal and its startup output, removes its
 * launch's marker (`src/pty/launch-handoff.ts`), whole or split across reads, before it reads
 * anything, so neither they nor `terminal:data` see it. The terminal's reader also records the
 * handoff for readiness, once visible text follows the marker: control sequences alone leave
 * the startup files' screen.
 */
import { registeredLaunchMarker } from "../pty/launch-handoff.ts";
import type { PtyProcess } from "../pty/types.ts";
import { PtyPaint } from "./pty-paint.ts";

/** How many characters at the end of `text` could begin `marker`. */
function markerPrefixLengthAtEnd(marker: string, text: string): number {
  for (let length = Math.min(marker.length - 1, text.length); length > 0; length--)
    if (marker.startsWith(text.slice(-length))) return length;
  return 0;
}

/**
 * One reader's view of a PTY's output: its launch's marker removed, and the handoff noted. A
 * launch that ends before
 * its marker can leave the last few bytes of its output held, when they began like the marker;
 * they are dropped. They are never the marker itself, which the clean shell writes at once.
 */
export class LaunchHandoffFilter {
  readonly #marker: string | undefined;
  #markerSeen = false;
  #paintedAfterHandoff = false;
  #trackingPaint = true;
  // Every byte the reader passes on, so a string the startup files left open is still open at
  // the marker, as in the terminal; only paint after the marker counts.
  readonly #paint = new PtyPaint();
  // Until the marker, a chunk's end that could begin it waits for the next chunk.
  #carry = "";

  /** A PTY whose launch writes no marker, `undefined`, never hands off, and passes as is. */
  constructor(marker: string | undefined) {
    this.#marker = marker;
  }

  /** The marker arrived, and visible text after it: a frame drawn now shows the CLI's paint. */
  get paintedAfterHandoff(): boolean {
    return this.#paintedAfterHandoff;
  }

  /** Nothing reads the handoff's paint any more: stop reading output for it, for good. */
  stopTrackingPaint(): void {
    this.#trackingPaint = false;
  }

  /** `data` without the marker; output before the marker is the startup files'. */
  strip(data: string): string {
    const marker = this.#marker;
    if (this.#markerSeen || marker === undefined) {
      this.#paintedAfterHandoff ||=
        this.#markerSeen && this.#trackingPaint && this.#paint.observe(data);
      return data;
    }
    const text = this.#carry + data;
    const at = text.indexOf(marker);
    if (at >= 0) {
      this.#markerSeen = true;
      this.#carry = "";
      const before = text.slice(0, at);
      const after = text.slice(at + marker.length);
      if (this.#trackingPaint) {
        this.#paint.observe(before);
        this.#paintedAfterHandoff = this.#paint.observe(after);
      }
      return before + after;
    }
    const held = markerPrefixLengthAtEnd(marker, text);
    this.#carry = text.slice(text.length - held);
    const passed = text.slice(0, text.length - held);
    if (this.#trackingPaint) this.#paint.observe(passed);
    return passed;
  }
}

/** A filter for one reader of `pty`'s output; output no session PTY wrote passes as is. */
export function launchHandoffFilter(
  pty: Pick<PtyProcess, "onData"> | undefined,
): LaunchHandoffFilter {
  return new LaunchHandoffFilter(pty === undefined ? undefined : registeredLaunchMarker(pty));
}

/**
 * Elwood's headless terminal model, the `xterm` a session's terminal parses its PTY into and its
 * caller view shares: never a parent app's renderer.
 */
type HeadlessTerminalModel = object;
// Readiness reads the handoff from the terminal it binds, through its model.
const modelHandoffs = new WeakMap<HeadlessTerminalModel, LaunchHandoffFilter>();

/** The filter for the terminal whose model `terminalModel` parses `pty`'s output. */
export function trackLaunchHandoff(
  terminalModel: HeadlessTerminalModel,
  pty: PtyProcess,
): LaunchHandoffFilter {
  const filter = launchHandoffFilter(pty);
  modelHandoffs.set(terminalModel, filter);
  return filter;
}

/**
 * The PTY `terminalModel` parses handed off to the CLI and visible text followed its marker; a
 * model that parses no session PTY never does.
 */
export function paintedAfterLaunchHandoff(terminalModel: HeadlessTerminalModel): boolean {
  return modelHandoffs.get(terminalModel)?.paintedAfterHandoff === true;
}

/** Readiness no longer reads the handoff of the PTY `terminalModel` parses (C-API-76). */
export function stopLaunchPaintTracking(terminalModel: HeadlessTerminalModel): void {
  modelHandoffs.get(terminalModel)?.stopTrackingPaint();
}
