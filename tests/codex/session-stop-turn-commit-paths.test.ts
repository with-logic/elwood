/**
 * Every path to a graceful shutdown during a Codex `Stop` hook meets the wait for the
 * turn's record, and the paths that must not wait do not (PRD §5.7, C-LIFE-13).
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import {
  quietProcessTree,
  setProcessTreeOpsForTests,
} from "../../src/runtime/shutdown/reap-tree.ts";
import {
  dispatchReady,
  installFakes,
  ptys,
  reapedGroups,
  resetFakes,
  rolloutHeader,
  tempDir,
} from "./helpers.ts";
import {
  appendRecord,
  endStarted,
  runningTurn,
  stopHook,
  stopHookUntilClosed,
  tracked,
  transcriptReads,
  unboundedCommitWait,
} from "./turn-commit-harness.ts";

afterEach(async () => {
  await endStarted();
  vi.restoreAllMocks();
  resetFakes();
});

type Observer = (session: CodexSessionApi, stop: () => void) => void;

// Each observer runs before the hook's `ready`, while Codex still waits on the hook.
test.each<[string, Observer]>([
  ["a hook observer", (session, stop) => session.on("hook", stop)],
  [
    "the Stop hook handler",
    (session, stop) =>
      session.on("hook:Stop", () => {
        stop();
        return undefined;
      }),
  ],
  ["an activity observer", (session, stop) => session.on("activity", stop)],
  ["a transcript observer", (session, stop) => session.on("codex:transcript", stop)],
])("C-LIFE-13 a stop from %s during the Stop hook waits for the turn's record", async (_name, observe) => {
  installFakes();
  unboundedCommitWait();
  const cwd = tempDir();
  const { session, path } = await runningTurn(cwd);
  // Publish after the Stop wait is armed, before its scan notifies transcript observers.
  session.on("hook", (event) => {
    if (event.hook_event_name === "Stop") appendRecord(path, "agent_message", "turn-1");
  });
  let shutdown: Promise<void> | undefined;
  observe(session, () => {
    shutdown ??= tracked(session.stop());
  });
  // An earlier background poll must not deliver the fixture's hook-time record.
  await transcriptReads(1);
  expect(shutdown).toBeUndefined();
  await stopHookUntilClosed(session, cwd, path);
  if (!shutdown) throw new Error("the observer did not stop the session");
  await transcriptReads(2);
  expect(ptys[0]!.killSignals).toEqual([]);
  appendRecord(path, "task_complete", "turn-1");
  await shutdown;
  expect(ptys[0]!.killSignals).toEqual(["SIGTERM"]);
});

test("C-LIFE-13 a Stop hook that blocks releases a stop its observer started", async () => {
  installFakes();
  unboundedCommitWait();
  const cwd = tempDir();
  const { session, path } = await runningTurn(cwd, {
    Stop: () => ({ decision: "block" as const, reason: "go on" }),
  });
  let shutdown: Promise<void> | undefined;
  session.on("hook", () => {
    shutdown ??= tracked(session.stop());
  });
  // With the bound lifted, only the block can release the stop before the record.
  await stopHookUntilClosed(session, cwd, path);
  await shutdown;
  expect(ptys[0]!.killSignals).toEqual(["SIGTERM"]);
});

/** Records the process-group SIGSTOPs the detached sweep sends, on a quiet fake tree. */
function groupStops(): string[] {
  const quiet = quietProcessTree();
  const stops: string[] = [];
  setProcessTreeOpsForTests({
    ...quiet,
    stopGroup: (pgid) => {
      stops.push(`SIGSTOP -${pgid}`);
      quiet.stopGroup(pgid);
    },
    killGroup: (pgid) => void reapedGroups.push(pgid),
  });
  return stops;
}

// Without a wait, the first signal goes out in the same tick as the call: SIGTERM for a
// stop, and for a kill the SIGSTOP of the CLI's group that starts the detached sweep.
test.each([
  ["kill forces termination", "kill", true, {}],
  ["a Stop without a transcript path leaves nothing to read", "stop", false, {}],
  [
    "a blocked Stop continues the turn",
    "stop",
    true,
    { Stop: () => ({ decision: "block" as const, reason: "go on" }) },
  ],
] as const)("C-LIFE-13 no commit wait: %s", async (_name, verb, withPath, hooks) => {
  installFakes();
  const stops = groupStops();
  const cwd = tempDir();
  const { session, path } = await runningTurn(cwd, hooks);
  await stopHook(session, cwd, withPath ? path : null);
  const shutdown = tracked(session[verb]());
  expect([...ptys[0]!.killSignals, ...stops]).toEqual(
    verb === "kill" ? [`SIGSTOP -${ptys[0]!.pid}`] : ["SIGTERM"],
  );
  await shutdown;
  expect(ptys[0]!.killSignals).toEqual([verb === "kill" ? "SIGKILL" : "SIGTERM"]);
});

test.each([
  false,
  true,
])("C-LIFE-13 a child Stop preserves the root commit wait (blocked %s)", async (blocked) => {
  installFakes();
  const cwd = tempDir();
  const { session, path } = await runningTurn(cwd, {
    Stop: (event) =>
      event.session_id === "child" && blocked
        ? { decision: "block", reason: "continue" }
        : undefined,
  });
  await stopHook(session, cwd, path);
  await stopHook(session, cwd, path, {
    session_id: "child",
    turn_id: blocked ? "turn-1" : "child-turn",
  });
  const shutdown = tracked(session.stop());
  try {
    expect(ptys[0]!.killSignals).toEqual([]);
    appendRecord(path, "task_complete", "child-turn");
    await transcriptReads(1);
    expect(ptys[0]!.killSignals).toEqual([]);
  } finally {
    appendRecord(path, "task_complete", "turn-1");
    await shutdown;
  }
  expect(ptys[0]!.killSignals).toEqual(["SIGTERM"]);
});

test("C-LIFE-13 a pending pre-root Stop cannot clear a newly established root's wait", async () => {
  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, rolloutHeader());
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const session = await startCodex({
    cwd,
    hooks: {
      Stop: async (event) => {
        if (event.session_id !== "child") return;
        entered.resolve();
        await finish.promise;
        return { decision: "block", reason: "continue" };
      },
    },
  });
  try {
    const child = stopHook(session, cwd, path, { session_id: "child" });
    await entered.promise;
    await dispatchReady(session.elwoodSessionId, cwd, { transcript_path: path });
    await stopHook(session, cwd, path);
    finish.resolve();
    await child;
    const shutdown = tracked(session.stop());
    expect(ptys[0]!.killSignals).toEqual([]);
    appendRecord(path, "task_complete", "turn-1");
    await shutdown;
    expect(ptys[0]!.killSignals).toEqual(["SIGTERM"]);
  } finally {
    finish.resolve();
    await session.teardown();
  }
});
