/** An orphaned updater or invalid native PID record must fail the sandbox canary (C-E2E-03). */
import type { SpawnSyncOptions } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { verifyCodexDaemonCleanup } from "../../../e2e/canary/codex-daemon.ts";
import { tempDir } from "../../../helpers/tmp.ts";

const sandbox = vi.hoisted(() => ({
  create: vi.fn(),
  start: vi.fn(),
  ps: vi.fn<(args: string[]) => string>(),
}));
vi.mock("../../../e2e/scratch.ts", () => ({
  makeProject: () => ({ cwd: "." }),
  sandboxedCodexHome: sandbox.create,
}));
vi.mock("node:child_process", async (originalModule) => {
  const original = await originalModule<typeof import("node:child_process")>();
  return {
    ...original,
    spawnSync(command: string, args: string[], options: SpawnSyncOptions) {
      if (command === "/bin/ps") {
        return { status: 0, stdout: sandbox.ps(args) };
      }
      sandbox.start(options.killSignal, options.timeout);
      return original.spawnSync(command, args, options);
    },
  };
});

afterEach(() => vi.restoreAllMocks());

test.each([
  ["stopped", undefined],
  ["updater zombie", undefined],
  ["PID reused", undefined],
  ["probe inconclusive", "could not confirm"],
  ["updater survived", "survived disposal"],
  ["duplicate PID", "distinct daemon and updater"],
] as const)("C-E2E-03 the native daemon canary reports %s", async (condition, failure) => {
  const root = tempDir();
  const home = join(root, "home");
  mkdirSync(home);
  const binary = join(root, "fake-codex");
  // Use the actual start command and home. The harmless executable writes the PID
  // record format recorded on 0.175.0; it starts no background process.
  writeFileSync(
    binary,
    [
      "#!/bin/sh",
      'test "$*" = "app-server daemon start" || exit 2',
      'dir="$CODEX_HOME/app-server-daemon"',
      'mkdir "$dir" || exit 1',
      'echo \'{"pid":101}\' > "$dir/daemon.pid"',
      `echo '{"pid":${condition === "duplicate PID" ? 101 : 102}}' > "$dir/daemon-updater.pid"`,
      "",
    ].join("\n"),
    { mode: 0o700 },
  );
  let disposed = false;
  const dispose = () => {
    disposed = true;
    rmSync(home, { recursive: true });
  };
  sandbox.create.mockReturnValue({ home, dispose });
  vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    expect(signal).toBe(0);
    expect([101, 102]).toContain(pid);
    if (disposed && (pid === 101 || condition === "stopped")) {
      throw Object.assign(new Error("gone"), { code: "ESRCH" });
    }
    return true;
  });
  sandbox.ps.mockImplementation((args) => {
    const pid = Number(args.at(-1));
    expect(args).toEqual(["-o", "stat=,lstart=", "-p", String(pid)]);
    expect([101, 102]).toContain(pid);
    if (disposed && condition === "probe inconclusive") return "";
    const state = disposed && condition === "updater zombie" ? "Z" : "S";
    const year = disposed && condition === "PID reused" ? "2026" : "2025";
    return `${state} Mon Dec  1 00:00:00 ${year}`;
  });
  const result = verifyCodexDaemonCleanup(binary);
  if (failure) await expect(result).rejects.toThrow(failure);
  else await expect(result).resolves.toBeUndefined();
  expect(sandbox.start).toHaveBeenLastCalledWith("SIGKILL", 60_000);
  expect(disposed).toBe(true);
});
