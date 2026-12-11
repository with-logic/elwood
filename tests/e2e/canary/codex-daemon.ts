/** Verify the real Codex daemon and updater exit when their private sandbox is disposed (C-E2E-03). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The canary runs these checks in its native test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isRecord } from "../../../src/core/predicates.ts";
import { runWithCleanup } from "../cleanup-steps.ts";
import { makeProject, sandboxedCodexHome } from "../scratch.ts";
import { ownerLiveness, processIdentity } from "../scratch-ownership/owner-identity.ts";

/** A daemon installation copies the selected binary into this disposable home. */
const daemonStartTimeoutMs = 60_000;

/** Read only the two PID records under the dedicated private daemon directory. */
function daemonProcesses(home: string) {
  const dir = join(home, "app-server-daemon");
  const files = readdirSync(dir).filter((name) => name.endsWith(".pid"));
  assert.equal(files.length, 2, "expected PID records for the daemon and updater");
  assert.equal(files.filter((file) => file.endsWith("-updater.pid")).length, 1);
  const processes = files.map((name) => {
    const record: unknown = JSON.parse(readFileSync(join(dir, name), "utf8"));
    const pid = isRecord(record) ? record["pid"] : record;
    assert.ok(typeof pid === "number" && Number.isSafeInteger(pid) && pid > 1);
    const observed = processIdentity(pid);
    assert.ok(
      observed && !observed.stat.startsWith("Z"),
      "Codex recorded an inactive daemon process",
    );
    return { pid, startTime: observed.startTime };
  });
  assert.equal(
    new Set(processes.map(({ pid }) => pid)).size,
    2,
    "expected distinct daemon and updater processes",
  );
  return processes;
}

export async function verifyCodexDaemonCleanup(binary: string): Promise<void> {
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, "check_for_update_on_startup = false\n", {
    login: false,
  });
  let processes: ReturnType<typeof daemonProcesses> = [];
  await runWithCleanup(() => {
    const start = spawnSync(binary, ["app-server", "daemon", "start"], {
      cwd: project.cwd,
      env: { ...process.env, CODEX_HOME: sandbox.home },
      stdio: "ignore",
      timeout: daemonStartTimeoutMs,
      killSignal: "SIGKILL",
    });
    assert.equal(start.status, 0, "Codex failed to start its private app-server daemon");
    processes = daemonProcesses(sandbox.home);
  }, [sandbox.dispose]);
  assert.ok(!existsSync(sandbox.home), "the sandbox still exists after disposal");
  for (const { pid, startTime } of processes) {
    let state = ownerLiveness(pid, startTime);
    // The process can exit between kill(0) and ps. One more probe confirms that race.
    if (state === "unknown") {
      await delay(50);
      state = ownerLiveness(pid, startTime);
    }
    assert.notEqual(state, "unknown", "could not confirm private daemon process disposal");
    assert.equal(state, "gone", "a private daemon process survived disposal");
  }
}
