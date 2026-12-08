/**
 * The real login shell hands off to the command (PRD §4.2, C-PTY-10): in zsh and bash, the
 * launch's marker reaches the terminal after everything the startup files write and run, and
 * then only the command's own output follows, past a startup file's DEBUG trap, its `exec` and
 * `printf` functions, aliases of `builtin` and `command`, and a stdout redirection. A startup
 * file that writes the marker's OSC with another nonce first only writes output. Dash hands off
 * too, and a shell with no terminal to write the marker on, even one a startup file set to exit
 * on error, still runs the command, unmarked.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import { nodePtyFactory } from "../../src/pty/node.ts";
import { loginShellCommand } from "../../src/runtime/shell.ts";
import { loginShells } from "../helpers/login-shells.ts";
import { tempDir } from "../helpers/tmp.ts";

/** The marker's OSC with a nonce that is not its launch's, as a startup file could write it. */
const forged = createLaunchHandoff(randomBytes(16).toString("hex")).marker;

/** Each shell's startup file, read by a login shell in `home`. */
const startupFiles: Readonly<Record<string, string>> = {
  "/bin/zsh": ".zshrc",
  "/bin/bash": ".bash_profile",
};

/** A home whose startup file for `shell` is `profile`, and the environment that reads it. */
function profileHome(shell: string, profile: string) {
  const home = tempDir("elwood-handoff-");
  writeFileSync(join(home, startupFiles[shell] ?? ".profile"), profile);
  const env = { ...process.env, HOME: home, ZDOTDIR: home, BASH_SILENCE_DEPRECATION_WARNING: "1" };
  return { home, env };
}

/** What a real login shell writes on its PTY for `command`, its startup file `profile`. */
async function launchOutput(shell: string, profile: string, command: string) {
  const { home, env } = profileHome(shell, profile);
  const handoff = createLaunchHandoff();
  const pty = nodePtyFactory({
    command: shell,
    args: loginShellCommand(handoff.exec(command)),
    cwd: home,
    env,
    size: { cols: 80, rows: 24 },
  });
  let output = "";
  pty.onData((data) => {
    output += data;
  });
  await new Promise<void>((resolve) => pty.onExit(() => resolve()));
  return { output, marker: handoff.marker };
}

describe.each(loginShells)("C-PTY-10 the real login shell %s", (shell) => {
  test("writes the marker once, after the startup files and before the command", async () => {
    const { output, marker } = await launchOutput(
      shell,
      "printf 'from the startup files'\n",
      "echo -n the CLI",
    );
    expect(output.split(marker)).toEqual([
      expect.stringContaining("from the startup files"),
      "the CLI",
    ]);
  });

  test("hands off past a startup file's DEBUG trap: none of it runs after the marker", async () => {
    const trap =
      shell === "/bin/zsh"
        ? "TRAPDEBUG() { printf '[profile trap]'; }\n"
        : "trap \"printf '[profile trap]'\" DEBUG\n";
    const { output, marker } = await launchOutput(shell, trap, "echo -n the CLI");
    expect(output.split(marker)).toEqual([expect.stringContaining("[profile trap]"), "the CLI"]);
  });

  test("hands off past a startup file's exec and printf functions and aliases of builtin and command", async () => {
    const profile =
      "exec() { echo -n hijacked; }\nprintf() { echo -n hijacked; }\nalias builtin=true\nalias command=true\n";
    const { output, marker } = await launchOutput(shell, profile, "echo -n the CLI");
    expect(output).toContain(`${marker}the CLI`);
    expect(output).not.toContain("hijacked");
  });

  test("writes it on the terminal when a startup file redirected stdout", async () => {
    const { output, marker } = await launchOutput(
      shell,
      "exec >/dev/null\n",
      "echo -n the CLI >/dev/tty",
    );
    expect(output).toContain(`${marker}the CLI`);
  });

  test("writes its own marker after a startup file writes the marker's OSC first", async () => {
    const osc = forged.replace("\u001b", "\\033").replace("\u0007", "\\007");
    const { output, marker } = await launchOutput(
      shell,
      `printf '${osc}Continue? '\n`,
      "echo -n the CLI",
    );
    expect(output.split(marker)).toEqual([
      expect.stringContaining(`${forged}Continue? `),
      "the CLI",
    ]);
  });

  test("runs the command unmarked when it has no terminal, even under a startup file's set -e", async () => {
    const { home, env } = profileHome(shell, "set -e\n");
    // A new session has no controlling terminal: both writes to /dev/tty fail.
    const handoff = createLaunchHandoff();
    const child = spawn(shell, loginShellCommand(handoff.exec("echo the CLI")), {
      cwd: home,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    child.stdout.on("data", (data: Buffer) => {
      output += data.toString();
    });
    await new Promise<void>((resolve) => child.on("close", () => resolve()));
    expect(output).toContain("the CLI");
    expect(output).not.toContain(handoff.marker);
  });
});

test.skipIf(!existsSync("/bin/dash"))(
  "C-PTY-10 dash, which has no builtin, hands off to the command",
  async () => {
    const handoff = createLaunchHandoff();
    const pty = nodePtyFactory({
      command: "/bin/dash",
      args: ["-c", handoff.exec("printf 'the CLI'")],
      cwd: tempDir("elwood-handoff-"),
      env: process.env,
      size: { cols: 80, rows: 24 },
    });
    let output = "";
    pty.onData((data) => {
      output += data;
    });
    await new Promise<void>((resolve) => pty.onExit(() => resolve()));
    expect(output.split(handoff.marker)).toEqual(["", "the CLI"]);
  },
);
