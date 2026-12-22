/** Real PTY input, resize, exit, and descriptor cleanup (C-E2E-01, C-PTY-11). */
import { execFileSync } from "node:child_process";
import { closeSync, cpSync, existsSync, openSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, onTestFinished, test } from "vitest";
import { nodePtyFactory } from "../../src/pty/node.ts";
import type { PtyExit } from "../../src/pty/types.ts";
import { attachPtyTerminal } from "../../src/terminal/headless.ts";
import { tempDir } from "../helpers/tmp.ts";

const fdExhaustionWorker = fileURLToPath(
  new URL("./fixtures/pty-fd-exhaustion.mjs", import.meta.url),
);
// The worker's own descriptor limit. Small, so filling the table is cheap.
const workerDescriptorLimit = 256;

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

/** Counts of this process's PTY masters, PTY slaves and kqueues (the exit watchers' type). */
function countPtyDescriptors() {
  const output = execFileSync("/usr/sbin/lsof", ["-n", "-P", "-p", String(process.pid), "-Fftn"], {
    encoding: "utf8",
    timeout: 5_000,
  });
  const rows = output.split("\n");
  return {
    masters: rows.filter((row) => row === "n/dev/ptmx").length,
    slaves: rows.filter((row) => /^n\/dev\/ttys\w+$/.test(row)).length,
    kqueues: rows.filter((row) => row === "tKQUEUE").length,
  };
}

test.skipIf(process.platform !== "darwin")(
  "C-PTY-11 natural and requested exits release the macOS PTY descriptors",
  async () => {
    const cwd = tempDir();
    const before = countPtyDescriptors();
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
          .toMatchObject(terminate ? { signal: 15 } : { exitCode: 0, signal: 0 });
      } finally {
        // Best-effort, bounded reaping of a child the assertions left running.
        // It never throws, so the first failed assertion stays the reported one.
        if (!exit) pty.kill("SIGKILL");
        for (let waited = 0; !exit && waited < 2_000; waited += 20) await delay(20);
        offData();
        offExit();
      }
    }
    expect(countPtyDescriptors()).toEqual(before);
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
    // Use a private copy so concurrent tests keep their working helper. Copy
    // only what node-pty's loader reads: its JavaScript, a local build if one
    // exists, and this platform's prebuild (the others add about 23 MB).
    const prebuild = join("prebuilds", `${process.platform}-${process.arch}`);
    for (const part of ["package.json", "lib", "build", prebuild]) {
      if (!existsSync(join(packagePath, part))) continue;
      cpSync(join(packagePath, part), join(fixture, part), {
        recursive: true,
        filter: (path) => basename(path) !== "spawn-helper",
      });
    }
    const { spawn } = require(fixture) as typeof import("node-pty");
    // An ordinary descriptor the host holds must survive the failed start.
    const sentinel = openSync(join(directory, "sentinel"), "w+");
    onTestFinished(() => closeSync(sentinel));
    const before = countPtyDescriptors();
    expect(() =>
      spawn("/bin/sh", ["-c", "exit 0"], { cwd: directory, env: { HOME: directory } }),
    ).toThrow(/posix_spawn/);
    expect(countPtyDescriptors()).toEqual(before);
    expect(writeSync(sentinel, "kept")).toBe(4);
  },
);

// Free descriptor slots left in a full table, and the native step each one
// lets the start reach before it fails: no PTY opens, only the scratch PTY
// opens, or the master opens and the slave cannot.
const exhaustionStages = [
  { free: 0, message: /^posix_openpt failed/ },
  { free: 1, message: /^posix_openpt failed/ },
  { free: 2, message: /^open slave pty failed/ },
] as const;

describe.skipIf(process.platform !== "darwin")(
  "C-PTY-11 a start that runs out of descriptors",
  () => {
    test.each(
      exhaustionStages,
    )("with $free free releases what it opened and closes nothing else", ({ free, message }) => {
      const packagePath = dirname(createRequire(import.meta.url).resolve("node-pty/package.json"));
      const output = execFileSync(
        "/bin/sh",
        [
          "-c",
          'ulimit -n "$1" && exec "$0" "$2" "$3" "$4"',
          process.execPath,
          String(workerDescriptorLimit),
          fdExhaustionWorker,
          packagePath,
          String(free),
        ],
        { encoding: "utf8", timeout: 10_000 },
      );
      const report: unknown = JSON.parse(output);
      // The message pins the native step the start reached; the descriptor
      // lists are the ownership guarantee.
      expect(report).toEqual({
        openBeforeSpawn: workerDescriptorLimit - free,
        threw: true,
        closed: [],
        opened: [],
        message: expect.stringMatching(message),
      });
    });
  },
);
