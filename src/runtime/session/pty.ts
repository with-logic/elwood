/**
 * Spawn a session's agent PTY: in the user's interactive login shell, after the startup files,
 * the guards and any step of its own, its launch hands off to the CLI (PRD §4.2, C-PTY-10). The
 * step the script runs and the marker the PTY's readers remove come from the one handoff drawn
 * here, so no launch can write one marker while its readers expect another.
 */
import { createLaunchHandoff, registerLaunchHandoff } from "../../pty/launch-handoff.ts";
import type { PtyProcess, PtySpawnOptions } from "../../pty/types.ts";
import { currentPtyFactory } from "../seams.ts";
import { loginShellCommand, userShell } from "../shell.ts";

/** A session's launch: a step to run before the handoff, and the CLI's shell words. */
export type SessionLaunch = {
  readonly before?: string;
  readonly command: string;
  /** Clean-shell setup before the marker, which may replace the executable word. */
  readonly handoffSetup?: string;
};

/**
 * Throws before it spawns anything when the random source cannot generate the handoff's nonce;
 * the caller reports `pty_start_failed`. A shell that cannot write the marker is no failure.
 */
export function spawnSessionPty(
  launch: SessionLaunch,
  options: Omit<PtySpawnOptions, "command" | "args">,
): PtyProcess {
  const handoff = createLaunchHandoff();
  const before = launch.before === undefined ? "" : `${launch.before}; `;
  const pty = currentPtyFactory()({
    ...options,
    command: userShell(),
    args: loginShellCommand(`${before}${handoff.exec(launch.command, launch.handoffSetup)}`),
  });
  registerLaunchHandoff(pty, handoff);
  return pty;
}
