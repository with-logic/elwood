/**
 * The launch shell's handoff to the agent CLI (PRD §4.2, §5.3, C-PTY-10, C-API-76). After the
 * user's startup files run, a session's launch shell writes its launch's marker to its terminal
 * just before it runs the CLI, so output after it was written once no startup file reads the
 * terminal. The marker carries a random nonce of its launch, so output before it cannot match
 * it by chance, or by replaying another launch's. Each reader of the session's PTY output, its
 * terminal and its startup output, removes it before it reads anything, so neither they nor
 * `terminal:data` see it; the terminal's reader also records the handoff for readiness.
 */
import { randomBytes } from "node:crypto";

/** The OSC the marker is, before its nonce: one no terminal acts on. */
const handoffOsc = "7766;elwood-launch";

/** One launch's handoff: the step its script runs, and the marker that step writes. */
export type LaunchHandoff = { readonly script: string; readonly marker: string };

/**
 * A launch's handoff. A startup file's `printf` function, or an alias of `command`, does not
 * replace its step, and a redirected stdout does not move `/dev/tty`. A shell that cannot write
 * the marker hands off unmarked, and the backstop's release never falls.
 */
export function createLaunchHandoff(nonce = randomBytes(16).toString("hex")): LaunchHandoff {
  const osc = `${handoffOsc};${nonce}`;
  return {
    script: `{ \\command printf '\\033]${osc}\\007' >/dev/tty; } 2>/dev/null; `,
    marker: `\u001b]${osc}\u0007`,
  };
}

// The marker each session PTY's launch writes, for the readers of its output.
const expectedMarkers = new WeakMap<object, string>();

/** `pty` runs a launch that writes `handoff`'s marker. */
export function expectLaunchHandoff(pty: object, handoff: LaunchHandoff): void {
  expectedMarkers.set(pty, handoff.marker);
}

/** How many characters at the end of `text` could begin `marker`. */
function markerPrefixAtEnd(marker: string, text: string): number {
  for (let length = Math.min(marker.length - 1, text.length); length > 0; length--)
    if (marker.startsWith(text.slice(-length))) return length;
  return 0;
}

/** One reader's view of a PTY's output: its launch's marker removed, and the handoff noted. */
export class LaunchHandoffFilter {
  readonly #marker: string | undefined;
  #markerSeen = false;
  #handedOff = false;
  // Until the marker, a chunk's end that could begin it waits for the next chunk.
  #carry = "";

  /** A PTY whose launch writes no marker, `undefined`, never hands off, and passes as is. */
  constructor(marker: string | undefined) {
    this.#marker = marker;
  }

  /** The marker arrived, and output after it: a frame drawn now is no startup file's. */
  get handedOff(): boolean {
    return this.#handedOff;
  }

  /** `data` without the marker; output before the marker is the startup files'. */
  strip(data: string): string {
    const marker = this.#marker;
    if (this.#markerSeen || marker === undefined) {
      this.#handedOff ||= this.#markerSeen && data.length > 0;
      return data;
    }
    const text = this.#carry + data;
    const at = text.indexOf(marker);
    if (at >= 0) {
      this.#markerSeen = true;
      this.#carry = "";
      const after = text.slice(at + marker.length);
      this.#handedOff = after.length > 0;
      return text.slice(0, at) + after;
    }
    const held = markerPrefixAtEnd(marker, text);
    this.#carry = text.slice(text.length - held);
    return text.slice(0, text.length - held);
  }
}

/** A filter for one reader of `pty`'s output. */
export function launchHandoffFilter(pty: object | undefined): LaunchHandoffFilter {
  return new LaunchHandoffFilter(pty === undefined ? undefined : expectedMarkers.get(pty));
}

// Readiness reads the handoff from the terminal it binds, through the renderer the PTY's
// terminal and the session's caller view of it share.
const renderedHandoffs = new WeakMap<object, LaunchHandoffFilter>();

/** The filter for the terminal that renders `pty`'s output on `renderer`. */
export function trackLaunchHandoff(renderer: object, pty: object): LaunchHandoffFilter {
  const filter = launchHandoffFilter(pty);
  renderedHandoffs.set(renderer, filter);
  return filter;
}

/** The PTY `renderer` draws handed off to the CLI; one that draws no session PTY never does. */
export function launchHandedOff(renderer: object): boolean {
  return renderedHandoffs.get(renderer)?.handedOff === true;
}
