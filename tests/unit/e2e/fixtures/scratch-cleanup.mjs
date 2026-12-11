/** Runs a native scratch lifecycle in a private Node test worker using only harmless detached children (C-E2E-03). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: private helpers run only inside the worker test.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { track, trackChildrenOf, waitForFixtureParent } from "./scratch-process-table.mjs";

const { cleanFixture, runWithCleanup, stillRunning } = await import(
  "../../../e2e/scratch-processes/cleanup.ts"
);
const { spawnScratchTree, scratchTreeReady } = await import(
  "../../../e2e/scratch-processes/fixture.ts"
);
const { processesUnder, stopProcessesUnder, TERM_GRACE_MS } = await import(
  "../../../e2e/scratch-processes.ts"
);
const { markScratchOwner, ownedScratchPrefixes } = await import(
  "../../../e2e/scratch-ownership/index.ts"
);

const mode = process.env.ELWOOD_SCRATCH_CASE;
const marker = process.env.ELWOOD_SCRATCH_MARKER;
assert.ok(marker, "the test must supply its fixture marker");
const ownedPids = [];
// Report as soon as a process starts so the outer test can reap it if this worker fails early.
function remember(dir, pid) {
  track(pid);
  ownedPids.push(pid);
  const reportFile = process.env.ELWOOD_SCRATCH_REPORT;
  // A worker timeout while updating the file leaves the previous complete report readable.
  writeFileSync(`${reportFile}.tmp`, JSON.stringify({ dir, pids: ownedPids }));
  renameSync(`${reportFile}.tmp`, reportFile);
}

/** A disposable stand-in for a process installed under a Codex home, with its own process group. */
async function daemon(dir, script) {
  writeFileSync(
    script,
    'process.send("ready"); process.disconnect(); setTimeout(() => process.exit(), 30000);',
  );
  const child = spawn(process.execPath, [script, marker], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  remember(dir, child.pid);
  await once(child, "message", { signal: AbortSignal.timeout(10_000) });
  child.unref();
  return child.pid;
}

async function processTree(t) {
  const dir = mkdtempSync(join(tmpdir(), ownedScratchPrefixes.cleanupProcesses));
  markScratchOwner(dir);
  const parent = spawnScratchTree(dir, marker);
  remember(dir, parent.pid);
  await scratchTreeReady(parent);
  const children = trackChildrenOf(parent.pid);
  assert.equal(children.length, 1);
  const pids = [parent.pid, ...children];
  for (const child of children) remember(dir, child);
  if (mode === "marker") {
    const failed = new Error("fixture failed before consuming its child's stdout");
    await assert.rejects(
      runWithCleanup(() => {
        throw failed;
      }, [() => cleanFixture(parent, marker, dir)]),
      (error) => error === failed,
    );
    return;
  }
  const running = processesUnder(dir);
  assert.deepEqual(running.map((row) => row.pid).sort(), [...pids].sort());
  const child = children[0];
  const signals = [];
  let reparented = false;
  t.mock.timers.enable({ apis: ["Date"] });
  t.mock.method(Atomics, "wait", (_array, _index, _value, ms) => {
    if (!reparented) {
      assert.equal(signals[0]?.name, "SIGTERM");
      waitForFixtureParent(
        child,
        (ppid) => {
          assert.ok(ppid !== undefined, "the fixture child must survive SIGTERM");
          return ppid !== parent.pid;
        },
        "the live fixture child did not reparent",
      );
      reparented = true;
    }
    t.mock.timers.tick(ms);
    return "timed-out";
  });
  stopProcessesUnder(dir, {
    send(pid, name) {
      if (pid === child) {
        if (name === "SIGKILL") assert.ok(reparented, "only escalate after the child reparented");
        signals.push({ name, at: Date.now() });
      }
      process.kill(pid, name);
      if (pid === child && name === "SIGKILL") {
        waitForFixtureParent(child, (ppid) => ppid === undefined, "fixture child survived SIGKILL");
      }
    },
  });
  assert.equal(signals[0]?.name, "SIGTERM");
  assert.equal(signals[1]?.name, "SIGKILL");
  assert.ok(
    signals[1].at - signals[0].at >= TERM_GRACE_MS,
    "the detached child received its TERM grace",
  );
  assert.deepEqual(
    stillRunning(running),
    [],
    "the signalled processes exited before fallback cleanup",
  );
  await cleanFixture(parent, marker, dir);
}

test("the worker exercises the selected scratch lifecycle", async (t) => {
  if (mode === "marker" || mode === "descendant") return processTree(t);
  const { makeProject, sandboxedCodexHome } = await import("../../../e2e/scratch.ts");
  const project = makeProject("codex");
  if (mode === "sweep") {
    await daemon(project.cwd, join(project.cwd, "left-running.mjs"));
    return; // The scratch module's real after hook stops the child and removes the project.
  }
  assert.ok(mode === "sandbox" || mode === "default");
  const sandbox =
    mode === "sandbox" ? sandboxedCodexHome(project, "", { login: false }) : undefined;
  const home = sandbox?.home ?? process.env.CODEX_HOME;
  const install = join(home, "packages", "app-server-daemon");
  mkdirSync(install, { recursive: true });
  const pids = [
    await daemon(home, join(install, "daemon.mjs")),
    await daemon(home, join(install, "updater.mjs")),
  ];
  assert.deepEqual(
    processesUnder(home)
      .map((row) => row.pid)
      .sort(),
    [...pids].sort(),
  );
  if (sandbox) {
    const { endCodexTest, codexLaunches } = await import("../../../e2e/codex-test-end.ts");
    await endCodexTest({ sessions: [], sandbox, launches: codexLaunches(), failure: undefined });
    assert.equal(
      existsSync(home),
      false,
      "sandbox disposal removed the home before the file sweep",
    );
  }
  // The default home's real process exit hook disposes of its pair.
});
