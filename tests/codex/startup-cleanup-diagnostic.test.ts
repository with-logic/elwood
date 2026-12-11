/**
 * Public-path coverage for the startup-cleanup diagnostic on Codex (PRD §9.1, C-ERR-08):
 * a start or resume whose group reap cannot be confirmed rejects with its original typed
 * error, which now names the unconfirmed reap. Group kills reach an injected fake killer
 * only; no real signal is issued.
 */

import { afterEach, assert, describe, expect, test, vi } from "vitest";
import { canonicalCodexHandoff } from "../../src/codex/executable.ts";
import { shellQuote } from "../../src/core/shell.ts";
import { resumeCodex, startCodex } from "../../src/index.ts";
import { setPtyFactoryForTests } from "../../src/runtime/seams.ts";
import * as headless from "../../src/terminal/headless.ts";
import { queueLaunchCredentialRecords } from "../helpers/launch-handoff.ts";
import {
  exitingDuringStartup,
  refuseGroupKills,
  rejection,
  startupExit,
} from "../helpers/startup-exit.ts";
import { holdStartup } from "../helpers/startup-frame.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

describe("C-ERR-08 an unconfirmed reap on a failed Codex start", () => {
  test("a fresh start names it on the typed error", async () => {
    installFakes();
    refuseGroupKills();
    setPtyFactoryForTests(exitingDuringStartup(ptys));
    const failure = await rejection(startCodex({ cwd: tempDir() }));
    expect(failure.code).toBe("codex_start_failed");
    expect(failure.message).toBe(`Codex exited with code ${startupExit.exitCode} before ready.`);
    expect(failure.details).toEqual({
      ...startupExit,
      cleanupErrorCode: "EPERM",
      cleanupProcessGroupId: ptys[0]!.pid,
    });
    expect(ptys[0]!.killSignals).toEqual([]);
  });

  test("a resume names it too", async () => {
    installFakes();
    const cwd = tempDir();
    const elwoodSessionId = await stoppedCodexSession(cwd);
    refuseGroupKills();
    setPtyFactoryForTests(exitingDuringStartup(ptys));
    const failure = await rejection(resumeCodex({ cwd, elwoodSessionId }));
    expect(failure.code).toBe("codex_start_failed");
    expect(failure.details).toEqual({
      ...startupExit,
      cleanupErrorCode: "EPERM",
      cleanupProcessGroupId: ptys[1]!.pid,
    });
    expect(ptys[1]!.killSignals).toEqual([]);
  });
});

async function stoppedCodexSession(cwd: string): Promise<string> {
  const original = await startCodex({ cwd });
  await ptys[0]!.dispatchHook(original.elwoodSessionId, {
    hook_event_name: "SessionStart",
    session_id: "codex-resume",
    cwd,
    source: "startup",
    model: "fixture",
  });
  await original.stop();
  return original.elwoodSessionId;
}

test.each([
  ["start", async (cwd: string) => () => startCodex({ cwd })],
  [
    "resume",
    async (cwd: string) => {
      const elwoodSessionId = await stoppedCodexSession(cwd);
      return () => resumeCodex({ cwd, elwoodSessionId });
    },
  ],
] as const)("C-API-61 protected Codex %s canonicalizes its executable and diagnoses a startup exit", async (_phase, prepare) => {
  installFakes();
  const launch = await prepare(tempDir());
  using attached = vi.spyOn(headless, "attachPtyTerminal");
  const held = await holdStartup(launch);
  try {
    const pty = ptys.at(-1);
    const terminal = attached.mock.results.at(-1)?.value;
    assert.isDefined(pty);
    assert.isDefined(terminal);
    expect(pty.options.args.at(-1)).toContain(shellQuote(canonicalCodexHandoff).slice(1, -1));
    queueLaunchCredentialRecords(pty, ["fixture-private-value"]);
    pty.emitData(
      "Error: could not start the app-server thread\r\nfs sandbox helper: fixture-private-value Operation not permitted",
    );
    await terminal.settled();
    pty.emitExit({ exitCode: 1 });
    const failure = rejection(held.starting);
    vi.useFakeTimers();
    held.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(await failure).toMatchObject({
      code: "codex_start_failed",
      details: { exitCode: 1 },
      message:
        "Codex exited with code 1 before ready: fs sandbox helper: [REDACTED] Operation not permitted",
    });
  } finally {
    vi.useRealTimers();
    held.release();
    await held.starting.then(
      (session) => session.teardown(),
      () => {},
    );
  }
});
