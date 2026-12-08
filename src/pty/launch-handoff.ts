/**
 * The launch shell's handoff to the agent CLI (PRD §4.2, C-PTY-10). After the user's startup
 * files and every other step of the launch, the login shell replaces itself with a clean
 * `/bin/sh` (`cleanShellExec`), which writes its launch's marker to its terminal and replaces
 * itself with the CLI. Nothing of the user's runs in the launch between the marker and the
 * CLI: the login shell, and with it every startup file's function, alias and trap, is gone, and
 * the clean shell reads and imports none. A process a startup file left running in the
 * background is not the launch's: it can still write to the terminal after the marker. The
 * marker carries a random nonce of its launch, so output before it cannot match it by chance,
 * or by replaying another launch's. The readers of the session's PTY output remove it
 * (`src/terminal/launch-handoff.ts`). The marker tells a reader of that output where the
 * startup files, which can draw a prompt of their own, handed the terminal to the CLI. The
 * clean shell writes it before its `exec`: should the CLI fail to start, the shell's error
 * follows it.
 */
import { randomBytes } from "node:crypto";
import { cleanShellExec } from "../core/shell.ts";
import type { PtyProcess } from "./types.ts";

/** The OSC the marker is, before its nonce: one no terminal acts on. */
const handoffOsc = "7766;elwood-launch";
/** A launch's nonce: 32 lowercase hexadecimal digits. */
const launchNonce = /^[0-9a-f]{32}$/;

/** One launch's handoff: the marker it writes, and the step that writes it and runs the CLI. */
export type LaunchHandoff = {
  readonly marker: string;
  /** The launch's last step: write the marker, then run `command`, the CLI's shell words. */
  readonly exec: (command: string) => string;
};

/**
 * A launch's handoff, with a random nonce of its own. The clean shell writes the marker to
 * `/dev/tty`, which a startup file's redirection of stdout does not move; one with no terminal
 * to write it on runs the CLI unmarked. `nonce`, for tests that rebuild a launch's marker, must
 * be 32 lowercase hexadecimal digits, or this throws.
 */
export function createLaunchHandoff(nonce = randomBytes(16).toString("hex")): LaunchHandoff {
  if (!launchNonce.test(nonce))
    throw new TypeError("A launch nonce is 32 lowercase hexadecimal digits.");
  const script = `{ printf "\\033]${handoffOsc};${nonce}\\007" >/dev/tty; } 2>/dev/null; exec "$@"`;
  return {
    marker: `\u001b]${handoffOsc};${nonce}\u0007`,
    exec: (command) => `${cleanShellExec(script, "elwood-launch")} ${command}`,
  };
}

/** A PTY whose output a reader reads. */
type ReadPty = Pick<PtyProcess, "onData">;
// The marker each session PTY's launch writes, for the readers of its output.
const launchMarkers = new WeakMap<ReadPty, string>();

/** Record that `pty` runs a launch that writes `handoff`'s marker. */
export function registerLaunchHandoff(pty: ReadPty, handoff: LaunchHandoff): void {
  launchMarkers.set(pty, handoff.marker);
}

/** The marker `pty`'s launch writes; a PTY no session launched has none. */
export function registeredLaunchMarker(pty: ReadPty): string | undefined {
  return launchMarkers.get(pty);
}
