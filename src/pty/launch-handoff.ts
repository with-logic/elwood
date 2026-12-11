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
 * (`src/terminal/launch/handoff.ts`). The marker tells a reader of that output where the
 * startup files, which can draw a prompt of their own, handed the terminal to the CLI. The
 * clean shell writes it before its `exec`: should the CLI fail to start, the shell's error
 * follows it. Before the marker, the shell writes a record of each of the CLI's credential
 * values (`credential-records.ts`), its digest salted with the launch's salt, which only
 * Elwood's memory and the launch's command line hold.
 */
import { randomBytes } from "node:crypto";
import { cleanShellExec } from "../core/shell.ts";
import { credentialRecordOsc, credentialRecordStep } from "./credential-records.ts";
import type { PtyProcess } from "./types.ts";

/** The OSC the marker is, before its nonce: one no terminal acts on. */
const handoffOsc = "7766;elwood-launch";
/** A launch's nonce, or its salt: 32 lowercase hexadecimal digits. */
const launchHex = /^[0-9a-f]{32}$/;

/** One launch's handoff: what it writes, and the step that writes it and runs the CLI. */
export type LaunchHandoff = {
  /** The marker the launch writes just before the CLI runs. */
  readonly marker: string;
  /** What each credential record the launch writes before its marker begins with. */
  readonly credentialHead: string;
  /** The salt of the records' digests: 32 lowercase hexadecimal digits. */
  readonly salt: string;
  /** The launch's last step: write the records and the marker, then run `command`, the CLI's shell words. */
  readonly exec: (command: string, setup?: string) => string;
};

/**
 * A launch's handoff, with a random nonce and salt of its own. The clean shell writes the records
 * and the marker to `/dev/tty`, which a startup file's redirection of stdout does not move; one
 * with no terminal to write them on runs the CLI unmarked. `nonce` and `salt`, for tests that
 * rebuild a launch's handoff, must each be 32 lowercase hexadecimal digits, or this throws.
 */
export function createLaunchHandoff(
  launch: { readonly nonce?: string; readonly salt?: string } = {},
): LaunchHandoff {
  const { nonce = randomBytes(16).toString("hex"), salt = randomBytes(16).toString("hex") } =
    launch;
  if (!launchHex.test(nonce))
    throw new TypeError("A launch nonce is 32 lowercase hexadecimal digits.");
  if (!launchHex.test(salt))
    throw new TypeError("A launch salt is 32 lowercase hexadecimal digits.");
  const script = `${credentialRecordStep({ nonce, salt })}{ printf "\\033]${handoffOsc};${nonce}\\007" >/dev/tty; } 2>/dev/null; exec "$@"`;
  return {
    marker: `\u001b]${handoffOsc};${nonce}\u0007`,
    credentialHead: `\u001b]${credentialRecordOsc};${nonce};`,
    salt,
    exec: (command, setup = "") => `${cleanShellExec(setup + script, "elwood-launch")} ${command}`,
  };
}

/** A PTY whose output a reader reads. */
type ReadPty = Pick<PtyProcess, "onData">;
/** What a reader of a launch's output needs: its marker, its records' head and their salt. */
export type LaunchMarking = Pick<LaunchHandoff, "marker" | "credentialHead" | "salt">;
// The marking of each session PTY's launch, for the readers of its output.
const launchMarkings = new WeakMap<ReadPty, LaunchMarking>();

/** Record that `pty` runs `handoff`'s launch. */
export function registerLaunchHandoff(pty: ReadPty, handoff: LaunchHandoff): void {
  const { marker, credentialHead, salt } = handoff;
  launchMarkings.set(pty, { marker, credentialHead, salt });
}

/** The marking of `pty`'s launch; a PTY no session launched has none. */
export function registeredLaunchMarking(pty: ReadPty): LaunchMarking | undefined {
  return launchMarkings.get(pty);
}
