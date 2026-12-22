/** Real PTY input, resize, exit, and descriptor cleanup (C-E2E-01, C-PTY-11). */
import { execFileSync } from "node:child_process";
import { cpSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { nodePtyFactory } from "../../src/pty/node.ts";
import type { PtyExit } from "../../src/pty/types.ts";
import { attachPtyTerminal } from "../../src/terminal/headless.ts";
import { tempDir } from "../helpers/tmp.ts";

const exhaustionWorker = fileURLToPath(new URL("./fixtures/pty-exhaustion.mjs", import.meta.url));

test("C-E2E-01 a child reads native PTY input and its terminal survives resize after exit", async () => {
  const cwd = tempDir();
  const size = { cols: 40, rows: 10 };
  const pty = nodePtyFactory({
    command: "/bin/sh",
    args: [
      "-c",
      `stty -echo && echo ready && while IFS= read -r line; do printf 'received %s\\n' "$line"; done`,
    ],
    cwd,
    env: { HOME: cwd },
    size,
  });
  let exited = false;
  const unsubscribe = pty.onExit(() => {
    exited = true;
  });
  const terminal = attachPtyTerminal(size, pty, () => {});
  try {
    await expect.poll(() => terminal.snapshot().text, { timeout: 5_000 }).toContain("ready");
    await terminal.sendInput("hello from elwood\r");
    await expect
      .poll(() => terminal.snapshot().text, { timeout: 5_000 })
      .toContain("received hello from elwood");
    const resized = { cols: 42, rows: 12 };
    terminal.resize(resized);
    expect(pty.resize(resized)).toBe("resized");
    expect(terminal.size).toEqual(resized);
    pty.kill("SIGTERM");
    await expect.poll(() => exited, { timeout: 5_000 }).toBe(true);
    expect(() => pty.resize({ cols: 43, rows: 12 })).not.toThrow();
  } finally {
    terminal.dispose();
    if (!exited) {
      pty.kill("SIGKILL");
      await expect.poll(() => exited, { timeout: 5_000 }).toBe(true);
    }
    unsubscribe();
  }
});

function openPtyDescriptors() {
  const output = execFileSync("/usr/sbin/lsof", ["-n", "-P", "-p", String(process.pid), "-Fftn"], {
    encoding: "utf8",
    timeout: 5_000,
  });
  const rows = output.split("\n");
  return {
    masters: rows.filter((row) => row === "n/dev/ptmx").length,
    slaves: rows.filter((row) => /^n\/dev\/ttys\w+$/.test(row)).length,
    queues: rows.filter((row) => row === "tKQUEUE").length,
  };
}

test.skipIf(process.platform !== "darwin")(
  "C-PTY-11 natural and requested exits release the macOS PTY descriptors",
  async () => {
    const cwd = tempDir();
    const before = openPtyDescriptors();
    for (const terminate of [false, true, false, true]) {
      const pty = nodePtyFactory({
        command: "/bin/sh",
        args: ["-c", terminate ? "echo ready; IFS= read -r line" : "exit 0"],
        cwd,
        env: { HOME: cwd },
        size: { cols: 40, rows: 10 },
      });
      let exit: PtyExit | undefined;
      let output = "";
      const offExit = pty.onExit((event) => {
        exit = event;
      });
      const offData = pty.onData((data) => {
        output += data;
      });
      try {
        if (terminate) {
          await expect.poll(() => output, { timeout: 2_000 }).toContain("ready");
          pty.kill("SIGTERM");
        }
        await expect
          .poll(() => exit, { timeout: 2_000 })
          .toMatchObject(terminate ? { signal: 15 } : { exitCode: 0 });
      } finally {
        if (!exit) {
          pty.kill("SIGKILL");
          await expect.poll(() => exit, { timeout: 2_000 }).toBeDefined();
        }
        offData();
        offExit();
      }
    }
    expect(openPtyDescriptors()).toEqual(before);
  },
);

test.skipIf(process.platform !== "darwin")(
  "C-PTY-11 a failed macOS spawn releases the descriptors it acquired",
  () => {
    const directory = tempDir();
    const require = createRequire(import.meta.url);
    const packagePath = dirname(require.resolve("node-pty/package.json"));
    const fixture = join(directory, "node-pty");
    // An absent spawn helper makes posix_spawn fail after opening the PTY.
    // Use a private copy so concurrent tests keep their working helper.
    cpSync(packagePath, fixture, {
      recursive: true,
      filter: (path) => basename(path) !== "spawn-helper",
    });
    const { spawn } = require(fixture) as typeof import("node-pty");
    const before = openPtyDescriptors();
    expect(() =>
      spawn("/bin/sh", ["-c", "exit 0"], { cwd: directory, env: { HOME: directory } }),
    ).toThrow(/posix_spawn/);
    expect(openPtyDescriptors()).toEqual(before);
  },
);

test.skipIf(process.platform !== "darwin")(
  "C-PTY-11 a spawn with no descriptor left fails without closing a descriptor it does not own",
  () => {
    const packagePath = dirname(createRequire(import.meta.url).resolve("node-pty/package.json"));
    // Every PTY allocation fails in a worker whose descriptor table is full, so
    // the native cleanup runs with none of its scratch descriptors acquired.
    const output = execFileSync(
      "/bin/sh",
      [
        "-c",
        'ulimit -n 256 && exec "$0" "$1" "$2"',
        process.execPath,
        exhaustionWorker,
        packagePath,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    const report: { open: number; closed: number[]; error: string } = JSON.parse(output);
    expect(report).toEqual({ open: 256, closed: [], error: expect.stringMatching(/posix_openpt/) });
  },
);
