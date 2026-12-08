/**
 * Removing the launch shell's handoff marker from a session's PTY output (PRD §4.2, C-PTY-10).
 * Each reader of that output, its terminal and its startup output, removes its launch's marker
 * (`src/pty/launch-handoff.ts`), whole or split across reads, before it reads anything, so
 * neither they nor `terminal:data` see it.
 */
import { registeredLaunchMarker } from "../pty/launch-handoff.ts";
import type { PtyProcess } from "../pty/types.ts";

/** How many characters at the end of `text` could begin `marker`. */
function markerPrefixLengthAtEnd(marker: string, text: string): number {
  for (let length = Math.min(marker.length - 1, text.length); length > 0; length--)
    if (marker.startsWith(text.slice(-length))) return length;
  return 0;
}

/**
 * One reader's view of a PTY's output: its launch's marker removed. A launch that ends before
 * its marker can leave the last few bytes of its output held, when they began like the marker;
 * they are dropped. They are never the marker itself, which the clean shell writes at once.
 */
export class LaunchHandoffFilter {
  readonly #marker: string | undefined;
  #markerSeen = false;
  // Until the marker, a chunk's end that could begin it waits for the next chunk.
  #carry = "";

  /** A PTY whose launch writes no marker, `undefined`, passes as is. */
  constructor(marker: string | undefined) {
    this.#marker = marker;
  }

  /** `data` without the marker; output before the marker is the startup files'. */
  strip(data: string): string {
    const marker = this.#marker;
    if (this.#markerSeen || marker === undefined) return data;
    const text = this.#carry + data;
    const at = text.indexOf(marker);
    if (at >= 0) {
      this.#markerSeen = true;
      this.#carry = "";
      return text.slice(0, at) + text.slice(at + marker.length);
    }
    const held = markerPrefixLengthAtEnd(marker, text);
    this.#carry = text.slice(text.length - held);
    return text.slice(0, text.length - held);
  }
}

/** A filter for one reader of `pty`'s output; output no session PTY wrote passes as is. */
export function launchHandoffFilter(
  pty: Pick<PtyProcess, "onData"> | undefined,
): LaunchHandoffFilter {
  return new LaunchHandoffFilter(pty === undefined ? undefined : registeredLaunchMarker(pty));
}
