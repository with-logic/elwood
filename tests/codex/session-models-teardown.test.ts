/**
 * `torn_down` is recorded by teardown itself, so it is not evidence the Codex process
 * exited. A setModel interrupted by a teardown whose termination did not take must
 * still wait out the exit bound before restoring config.toml (PRD §5.7, C-CODEX-14).
 */
import { readFileSync } from "node:fs";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { startCodex } from "../../src/index.ts";
import { PtyExitLatch } from "../../src/pty/exit-latch.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import {
  driveUntilConfigWritten,
  restoreCodexHome,
  sandboxCodexHome,
  switchedConfig,
  userConfig,
} from "./session-models-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
  restoreCodexHome();
});

test("C-CODEX-14 a teardown that did not kill the CLI does not release the restore", async () => {
  const cwd = tempDir();
  const configPath = sandboxCodexHome(cwd);
  installFakes();
  const session = await startCodex({ cwd });
  await becomeReady(session.elwoodSessionId, cwd);
  await expect.poll(() => session.status).toBe("ready");
  const setting = session.setModel("gpt-5.4", { timeoutMs: 20_000 }).catch((error) => error.code);
  // Codex has persisted the selection; its confirmation is still in flight.
  await driveUntilConfigWritten(configPath, switchedConfig);
  const pty = ptys[0]!;
  // The signal does not take: the process stays alive, so teardown reports `torn_down`
  // without the PTY ever exiting. That status must not be read as proof the CLI is gone.
  pty.kill = () => {};
  vi.useFakeTimers();
  let restoreWaitStartedAtMs: number | undefined;
  const within = PtyExitLatch.prototype.within;
  const exitWait = vi.spyOn(PtyExitLatch.prototype, "within").mockImplementation(function (
    this: PtyExitLatch,
    timeoutMs,
    options,
  ) {
    if (options?.unref) restoreWaitStartedAtMs = Date.now();
    return within.call(this, timeoutMs, options);
  });
  onTestFinished(() => {
    exitWait.mockRestore();
  });
  const tearing = session.teardown().catch((error) => error.message);
  // The caller is released at once; the restore is what must keep waiting.
  expect(await setting).toBe("session_not_running");
  // Teardown records `torn_down` even though its signal did not take, so the session
  // reports a terminal status while the CLI is still alive and able to write its
  // selection. The restore must NOT have fired off the back of that status.
  await vi.waitFor(() => expect(session.status).toBe("torn_down"), { timeout: 4_000 });
  expect(readFileSync(configPath, "utf8")).toBe(switchedConfig);
  // The five-second bound still releases it, so a stuck CLI cannot hold the lock for good.
  if (restoreWaitStartedAtMs === undefined) throw new Error("The restore never waited for exit.");
  await vi.advanceTimersByTimeAsync(restoreWaitStartedAtMs + 4_999 - Date.now());
  expect(readFileSync(configPath, "utf8")).toBe(switchedConfig);
  await vi.advanceTimersByTimeAsync(1);
  expect(readFileSync(configPath, "utf8")).toBe(userConfig);
  await tearing;
  pty.emitExit({ exitCode: 0 });
}, 30_000);

/**
 * The exit barrier must also be LATCHED: `waitForCliExit` runs after the picker rejected, by
 * which time the exit that closed the session has usually already fired. Subscribing
 * without checking that latch would make every ordinary close wait out the full bound.
 */
test("C-CODEX-14 a CLI that already exited restores without waiting out the bound", async () => {
  const cwd = tempDir();
  const configPath = sandboxCodexHome(cwd);
  installFakes();
  const session = await startCodex({ cwd });
  await becomeReady(session.elwoodSessionId, cwd);
  await expect.poll(() => session.status).toBe("ready");
  const setting = session.setModel("gpt-5.4", { timeoutMs: 20_000 }).catch((error) => error.code);
  await driveUntilConfigWritten(configPath, switchedConfig);
  const started = Date.now();
  // The fake PTY exits synchronously on kill, so the exit precedes the restore decision.
  await session.kill().catch(() => undefined);
  expect(await setting).toBe("session_not_running");
  await expect.poll(() => readFileSync(configPath, "utf8"), { timeout: 4_000 }).toBe(userConfig);
  expect(Date.now() - started).toBeLessThan(4_000);
}, 30_000);
