/**
 * The real login shell hands off to the command (PRD §4.2, C-PTY-10): in zsh and bash, the
 * launch's marker reaches the terminal after everything the startup files' own commands write,
 * and then only the command's output follows, past a startup file's DEBUG trap, its `exec` and
 * `printf` functions, aliases of `builtin` and `command`, and a stdout redirection. A startup
 * file that writes the marker's OSC with another nonce first only writes output. Dash hands off
 * too, and a shell with no terminal to write the marker on, even one a startup file set to exit
 * on error, still runs the command, unmarked.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import { nodePtyFactory } from "../../src/pty/node.ts";
import { loginShellCommand } from "../../src/runtime/shell.ts";
import { LaunchHandoffFilter } from "../../src/terminal/launch/handoff.ts";
import {
  environmentWithoutCredentials,
  handoffShells,
  launchOutput,
  profileHome,
  shellFixtures,
} from "../helpers/login-shell-handoff.ts";
import { tempDir } from "../helpers/tmp.ts";

/** The marker's OSC with a nonce that is not its launch's, as a startup file could write it. */
const forged = createLaunchHandoff().marker;

describe.each(handoffShells)("C-PTY-10 the real login shell %s", (shell) => {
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
    const { output, marker } = await launchOutput(
      shell,
      shellFixtures[shell].debugTrap,
      "echo -n the CLI",
    );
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
    const { output, marker, handoff } = await launchOutput(
      shell,
      `printf '${osc}Continue? '\n`,
      "echo -n the CLI",
    );
    expect(output.split(marker)).toEqual([
      expect.stringContaining(`${forged}Continue? `),
      "the CLI",
    ]);
    // The terminal's reader hands off only at the launch's own marker (C-API-76).
    const filter = new LaunchHandoffFilter(handoff);
    const [beforeHandoff, afterHandoff] = output.split(marker);
    filter.strip(beforeHandoff ?? "");
    expect(filter.paintedAfterHandoff).toBe(false);
    filter.strip(`${marker}${afterHandoff}`);
    expect(filter.paintedAfterHandoff).toBe(true);
  });

  test("runs the command unmarked when it has no terminal, even under a startup file's set -e", async () => {
    const { home, env } = profileHome(shell, "set -e\n");
    // A new session has no controlling terminal: the clean shell's write to /dev/tty fails.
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
      env: environmentWithoutCredentials(),
      size: { cols: 80, rows: 24 },
    });
    let output = "";
    pty.onData((data) => {
      output += data;
    });
    await new Promise<void>((resolve) => pty.onExit(() => resolve()));
    // With no credential variables, only the count record, of none, comes before the marker.
    const noCredentials = `${handoff.credentialHead}count;0\u0007`;
    expect(output.split(handoff.marker)).toEqual([noCredentials, "the CLI"]);
  },
);
