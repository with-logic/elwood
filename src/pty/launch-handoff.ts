/**
 * The launch shell's handoff to the agent CLI (PRD §4.2, §5.3, C-PTY-10, C-API-76). After the
 * user's startup files run, a session's launch shell writes `launchHandoffMarker` to its
 * terminal just before it runs the CLI, so any output after it was written once no startup file
 * can read the terminal. Each reader of a session's PTY output, its terminal and its startup
 * output, removes the marker before it reads anything, so neither they nor `terminal:data` see
 * it; the terminal's reader also records the handoff for readiness.
 */

/** An OSC no terminal acts on: written once, after the startup files, before the CLI. */
export const launchHandoffMarker = "\u001b]7766;elwood-launch\u0007";

/**
 * The launch script's step that writes the marker. A startup file's `printf` function, or an
 * alias of `command`, does not replace it, and a redirected stdout does not move `/dev/tty`. A
 * shell that cannot write it hands off unmarked, and the backstop's release never falls.
 */
export const launchHandoffScript =
  "{ \\command printf '\\033]7766;elwood-launch\\007' >/dev/tty; } 2>/dev/null; ";

/** How many characters at the end of `text` could begin the marker. */
function markerPrefixAtEnd(text: string): number {
  for (let length = Math.min(launchHandoffMarker.length - 1, text.length); length > 0; length--)
    if (launchHandoffMarker.startsWith(text.slice(-length))) return length;
  return 0;
}

/** One reader's view of a PTY's output, with the marker removed. */
export class LaunchHandoffFilter {
  #markerSeen = false;
  #handedOff = false;
  // Until the marker, a chunk's end that could begin it waits for the next chunk.
  #carry = "";

  /** The marker arrived, and output after it: a frame drawn now is no startup file's. */
  get handedOff(): boolean {
    return this.#handedOff;
  }

  /** `data` without the marker; output before the marker is the startup files'. */
  strip(data: string): string {
    if (this.#markerSeen) {
      this.#handedOff ||= data.length > 0;
      return data;
    }
    const text = this.#carry + data;
    const at = text.indexOf(launchHandoffMarker);
    if (at >= 0) {
      this.#markerSeen = true;
      this.#carry = "";
      const after = text.slice(at + launchHandoffMarker.length);
      this.#handedOff = after.length > 0;
      return text.slice(0, at) + after;
    }
    const held = markerPrefixAtEnd(text);
    this.#carry = text.slice(text.length - held);
    return text.slice(0, text.length - held);
  }
}

// Readiness reads the handoff from the terminal it binds, through the renderer the PTY's
// terminal and the session's caller view of it share.
const renderedHandoffs = new WeakMap<object, LaunchHandoffFilter>();

/** The filter for the terminal that renders a PTY's output on `renderer`. */
export function trackLaunchHandoff(renderer: object): LaunchHandoffFilter {
  const filter = new LaunchHandoffFilter();
  renderedHandoffs.set(renderer, filter);
  return filter;
}

/** The PTY `renderer` draws handed off to the CLI; one that draws no PTY never does. */
export function launchHandedOff(renderer: object): boolean {
  return renderedHandoffs.get(renderer)?.handedOff === true;
}
