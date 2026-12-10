/**
 * Real login shells running a session launch's handoff step (PRD §4.2, C-PTY-10), each in a
 * home whose startup file the test writes, for the real-shell handoff tests.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { credentialWords } from "../../src/pty/credential-records.ts";
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import { nodePtyFactory } from "../../src/pty/node.ts";
import { loginShellCommand } from "../../src/runtime/shell.ts";
import { tempDir } from "./tmp.ts";

const shells = ["/bin/zsh", "/bin/bash"] as const;
/** A login shell the handoff tests run. */
export type HandoffShell = (typeof shells)[number];

/** Each shell's startup file, which its login reads, and a startup file's DEBUG trap in it. */
export const shellFixtures = {
  "/bin/zsh": { startupFile: ".zshrc", debugTrap: "TRAPDEBUG() { printf '[profile trap]'; }\n" },
  "/bin/bash": {
    startupFile: ".bash_profile",
    debugTrap: "trap \"printf '[profile trap]'\" DEBUG\n",
  },
} as const satisfies Record<
  HandoffShell,
  { readonly startupFile: string; readonly debugTrap: string }
>;

/** The handoff test shells this machine has. */
export const handoffShells: readonly HandoffShell[] = shells.filter((shell) => existsSync(shell));

/** A name the launch reports the value of (C-PTY-10). */
const credentialName = new RegExp(credentialWords.join("|"), "i");

/**
 * This process's environment without the variables the launch reports, so a handoff test's
 * launch writes only the credential records the test exports, and none of the machine's.
 */
export function environmentWithoutCredentials(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !credentialName.test(name)),
  );
}

/** A home whose startup file for `shell` is `profile`, and the environment that reads it. */
export function profileHome(shell: HandoffShell, profile: string) {
  const home = tempDir("elwood-handoff-");
  writeFileSync(join(home, shellFixtures[shell].startupFile), profile);
  const env = {
    ...environmentWithoutCredentials(),
    HOME: home,
    ZDOTDIR: home,
    BASH_SILENCE_DEPRECATION_WARNING: "1",
  };
  return { home, env };
}

/** What a real login shell writes on its PTY for `command`, its startup file `profile`. */
export async function launchOutput(shell: HandoffShell, profile: string, command: string) {
  const { home, env } = profileHome(shell, profile);
  const handoff = createLaunchHandoff();
  const pty = nodePtyFactory({
    command: shell,
    args: loginShellCommand(handoff.exec(command)),
    cwd: home,
    env,
    size: { cols: 200, rows: 24 },
  });
  let output = "";
  pty.onData((data) => {
    output += data;
  });
  await new Promise<void>((resolve) => pty.onExit(() => resolve()));
  return { output, marker: handoff.marker, handoff };
}
