/**
 * The launch shell's handoff marker (PRD §4.2, C-PTY-10): the real login shell writes it on its
 * terminal after the startup files, past a startup file's `printf` function and stdout
 * redirection, and each reader removes it, whole or split across reads, and learns the handoff
 * only from output after it.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  LaunchHandoffFilter,
  launchHandedOff,
  launchHandoffMarker,
  trackLaunchHandoff,
} from "../../src/pty/launch-handoff.ts";
import { nodePtyFactory } from "../../src/pty/node.ts";
import { loginShellCommand } from "../../src/runtime/shell.ts";
import { tempDir } from "../helpers/tmp.ts";

const marker = launchHandoffMarker;

describe("C-PTY-10 a reader of the PTY's output", () => {
  test("passes the startup files' output and removes the marker", () => {
    const filter = new LaunchHandoffFilter();
    expect(filter.strip("Continue? [y/N] ")).toBe("Continue? [y/N] ");
    expect(filter.handedOff).toBe(false);
    expect(filter.strip(`answer\r\n${marker}`)).toBe("answer\r\n");
    // The marker alone is no frame of the CLI's, and neither is an empty read.
    expect(filter.handedOff).toBe(false);
    expect(filter.strip("")).toBe("");
    expect(filter.handedOff).toBe(false);
    expect(filter.strip("the CLI")).toBe("the CLI");
    expect(filter.handedOff).toBe(true);
  });

  test("hands off on output after the marker in the same read", () => {
    const filter = new LaunchHandoffFilter();
    expect(filter.strip(`profile${marker}the CLI`)).toBe("profilethe CLI");
    expect(filter.handedOff).toBe(true);
  });

  test.each(
    Array.from({ length: marker.length - 1 }, (_, at) => at + 1),
  )("removes a marker split after its first %i characters", (at) => {
    const filter = new LaunchHandoffFilter();
    const first = filter.strip(`profile${marker.slice(0, at)}`);
    expect(first).toBe("profile");
    expect(first + filter.strip(`${marker.slice(at)}the CLI`)).toBe("profilethe CLI");
    expect(filter.handedOff).toBe(true);
  });

  test("lets a read's end that only began like the marker through with the next read", () => {
    const filter = new LaunchHandoffFilter();
    expect(filter.strip("profile\u001b]77")).toBe("profile");
    expect(filter.strip("0;title\u0007")).toBe("\u001b]770;title\u0007");
    expect(filter.handedOff).toBe(false);
  });

  test("passes output after the marker untouched, even a second marker", () => {
    const filter = new LaunchHandoffFilter();
    filter.strip(`${marker}the CLI`);
    expect(filter.strip(`quoted ${marker.slice(0, 3)}`)).toBe(`quoted ${marker.slice(0, 3)}`);
  });

  test("records the handoff for readiness on the renderer it draws, and on no other", () => {
    const renderer = {};
    const filter = trackLaunchHandoff(renderer);
    expect(launchHandedOff(renderer)).toBe(false);
    filter.strip(`${marker}the CLI`);
    expect(launchHandedOff(renderer)).toBe(true);
    expect(launchHandedOff({})).toBe(false);
  });
});

const zsh = "/bin/zsh";

/** What a real zsh login shell writes on its PTY for `command`, startup files from `zshrc`. */
async function launchOutput(zshrc: string, command: string): Promise<string> {
  const home = tempDir("elwood-handoff-");
  writeFileSync(join(home, ".zshrc"), zshrc);
  const pty = nodePtyFactory({
    command: zsh,
    args: loginShellCommand(command),
    cwd: home,
    env: { ...process.env, HOME: home, ZDOTDIR: home },
    size: { cols: 80, rows: 24 },
  });
  let output = "";
  pty.onData((data) => {
    output += data;
  });
  await new Promise<void>((resolve) => pty.onExit(() => resolve()));
  return output;
}

describe.skipIf(!existsSync(zsh))("C-PTY-10 the real login shell", () => {
  test("writes the marker once, after the startup files and before the command", async () => {
    const output = await launchOutput("print -n 'from the startup files'\n", "print -n the CLI");
    expect(output.split(marker)).toEqual([
      expect.stringContaining("from the startup files"),
      "the CLI",
    ]);
  });

  test("writes it past a startup file's printf function and alias", async () => {
    const zshrc = "printf() { builtin print -n hijacked; }\nalias command=true\n";
    const output = await launchOutput(zshrc, "print -n the CLI");
    expect(output).toContain(`${marker}the CLI`);
    expect(output).not.toContain("hijacked");
  });

  test("writes it on the terminal when a startup file redirected stdout", async () => {
    const output = await launchOutput("exec >/dev/null\n", "print -n the CLI >/dev/tty");
    expect(output).toContain(`${marker}the CLI`);
  });
});
