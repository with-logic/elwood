/**
 * Public shutdown of real PTY groups in the observed native hook and Codex shell-snapshot
 * shapes (PRD §5.3/§9.4, C-LIFE-10). A harmless Node leader replaces the installed CLI.
 */
import { afterEach, expect, test, vi } from "vitest";
import { startClaude, startCodex } from "../../src/index.ts";
import { PtyExitLatch } from "../../src/pty/exit-latch.ts";
import { setPtyFactoryForTests } from "../../src/runtime/seams.ts";
import { resetProcessTreeOpsForTests } from "../../src/runtime/shutdown/reap-tree.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import {
  type DetachedTree,
  detachedDescendantPids,
  detachedShape,
  observedProcessShape,
  startDetachedTree,
  waitForTreeProcessPid,
} from "../helpers/detached-tree.ts";
import { pollGone } from "../helpers/process-liveness.ts";

afterEach(() => {
  vi.restoreAllMocks();
  claude.resetFakes();
  codex.resetFakes();
});

function launch(agent: "claude" | "codex", tree: DetachedTree) {
  const harness = agent === "claude" ? claude : codex;
  harness.installFakes(); // Only version discovery and the launch command need stand-ins.
  resetProcessTreeOpsForTests();
  setPtyFactoryForTests(() => tree.pty);
  const start = agent === "claude" ? startClaude : startCodex;
  return start({ cwd: harness.tempDir(), autotrust: true });
}

test.each([
  ["claude", "teardown", "hook"],
  ["codex", "teardown", "hook"],
  ["codex", "kill", "snapshot"],
  ["codex", "teardown", "snapshot"],
] as const)("C-LIFE-10 %s %s reaps the PTY leader and detached %s process tree", async (agent, verb, shape) => {
  const tree = startDetachedTree(shape === "snapshot" ? "snapshot" : "");
  const session = await launch(agent, tree);
  try {
    const [child, grandchild] = await detachedDescendantPids(tree);
    const leader = tree.pty.pid;
    const expected = detachedShape(leader, child, grandchild);
    if (shape === "snapshot") expected[grandchild] = `ppid=${child} pgid=${child}`;
    expect(await observedProcessShape([leader, child, grandchild])).toEqual(expected);
    await session[verb]();
    for (const pid of [leader, child, grandchild]) {
      expect(await pollGone({ pid, timeoutMs: 2_000 }), `reaped pid ${pid}`).toBe(true);
    }
    if (verb === "teardown") await session.teardown();
  } finally {
    await session.teardown();
  }
});

test("C-LIFE-10 Claude stop reaps a detached hook launched on SIGTERM after the graceful window", async () => {
  const tree = startDetachedTree("late-until-seen");
  const session = await launch("claude", tree);
  try {
    // Wait for the leader to install its signal handler before requesting a graceful stop.
    await detachedDescendantPids(tree);
    let hookPid = 0;
    const within = PtyExitLatch.prototype.within;
    vi.spyOn(PtyExitLatch.prototype, "within").mockImplementationOnce(async function (
      this: PtyExitLatch,
    ) {
      // Real SIGTERM starts the hook. Shorten only the deadline once the hook is observable.
      hookPid = await waitForTreeProcessPid(tree, "late");
      expect(await observedProcessShape([hookPid])).toEqual({
        [hookPid]: `ppid=${tree.pty.pid} pgid=${hookPid}`,
      });
      return within.call(this, 1);
    });
    await session.stop();
    expect(hookPid).toBeGreaterThan(1);
    expect(await pollGone({ pid: hookPid, timeoutMs: 2_000 })).toBe(true);
    expect(await pollGone({ pid: tree.pty.pid, timeoutMs: 2_000 })).toBe(true);
  } finally {
    await session.teardown();
  }
});
