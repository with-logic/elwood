/** C-CLI-09 headless Codex exit diagnostics before and after readiness. */
import { expect, test } from "vitest";
import { executeRun } from "../../src/cli/run/index.ts";
import { AsyncOutputSink } from "../../src/cli/stream.ts";
import { finishCodexExit } from "../../src/codex/session/startup-exit.ts";
import { effectiveRequest as request } from "./main-fakes.ts";
import { FakeCliSession, FakeSignals, MemoryWriter } from "./run-fakes.ts";

const nativeReason = "fs sandbox helper: Operation not permitted";

function exitCodex(session: FakeCliSession, everReady: boolean): void {
  const live = Object.assign(session.underlying, { everReady, submitExit: () => {} });
  finishCodexExit(live, { exitCode: 1 }, () => nativeReason, session.emitter);
}

async function runUntilFailure(session: FakeCliSession) {
  const stderr = new MemoryWriter();
  const io = {
    stdout: new AsyncOutputSink(new MemoryWriter()),
    stderr: new AsyncOutputSink(stderr),
  };
  const exitCode = await executeRun(request(), session, io, { signals: new FakeSignals() });
  return { exitCode, stderr: stderr.value };
}

test("C-CLI-09 a Codex exit after launch and before ready names its code and reason", async () => {
  const session = new FakeCliSession();
  session.setupWork = async (current) => {
    await current.start();
    exitCodex(current, false);
  };
  expect(await runUntilFailure(session)).toEqual({
    exitCode: 1,
    stderr: `elwood: Codex exited with code 1 before ready: ${nativeReason}\n`,
  });
});

test("C-CLI-09 a Codex exit after readiness uses the turn failure message", async () => {
  const session = new FakeCliSession();
  session.setupWork = async (current) => {
    await current.start();
    exitCodex(current, true);
  };
  expect(await runUntilFailure(session)).toEqual({
    exitCode: 1,
    stderr: "elwood: Agent exited before completing the turn.\n",
  });
});

test("C-CLI-09 an exit emitted before the CLI has a session uses the generic exit message", async () => {
  const session = new FakeCliSession();
  session.setupWork = async (current) => exitCodex(current, false);
  expect(await runUntilFailure(session)).toEqual({
    exitCode: 1,
    stderr: "elwood: Agent exited before completing the turn.\n",
  });
});
