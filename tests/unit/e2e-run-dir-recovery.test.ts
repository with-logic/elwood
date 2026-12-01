/** Recover a shared run directory only after the last worker closes it (PRD §12, C-E2E-40). */

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { afterQuietPeriod, childEnv, startAndExit } from "../helpers/e2e-codex-owner.ts";
import { tempDir } from "../helpers/tmp.ts";

const runDirModule = resolve(import.meta.dirname, "../e2e/run-dir.ts");

test("C-E2E-40 recovery waits for a surviving worker's inherited run directory", async () => {
  const tmp = tempDir("run-dir-recovery-");
  const env = childEnv(tmp);
  delete env["ELWOOD_E2E_RUN_DIR"];
  const code = `
    import { writeSync } from "node:fs";
    const { e2eRunDir } = await import(${JSON.stringify(runDirModule)});
    writeSync(1, e2eRunDir + "\\n");
  `;
  const args = ["--no-warnings", "--input-type=module", "-e"];
  const owner = spawnSync(
    process.execPath,
    [...args, `${code}process.kill(process.pid, "SIGKILL");`],
    {
      env,
      encoding: "utf8",
      timeout: 10_000,
    },
  );
  expect(owner.signal, owner.stderr).toBe("SIGKILL");
  const runDir = owner.stdout.trim();
  expect(existsSync(runDir)).toBe(true);

  // Supply the run path after launch, so neither argv nor the native launch environment
  // can stand in for the descriptor this worker is expected to keep open.
  const workerCode = `
    import { once } from "node:events";
    const [path] = await once(process.stdin, "data");
    process.env.ELWOOD_E2E_RUN_DIR = String(path);
    ${code}
    setInterval(() => {}, 1000);
  `;
  const worker = spawn(process.execPath, [...args, workerCode], {
    env,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 10_000,
  });
  worker.stdin.end(runDir);
  const closed = once(worker, "close");
  try {
    const reported = once(worker.stdout, "data").then(([data]) => String(data).trim());
    expect(
      await Promise.race([
        reported,
        closed.then(([status]) => {
          throw new Error(`worker exited ${status} before reporting its run directory`);
        }),
      ]),
    ).toBe(runDir);
    if (!worker.pid) throw new Error("worker did not start");
    const next = startAndExit(env, { prelude: afterQuietPeriod, fixturePids: [worker.pid] });
    expect(next.status, next.stderr).toBe(0);
    expect(next.stderr).toBe("");
    expect(existsSync(runDir)).toBe(true);
    expect(worker.signalCode).toBeNull();
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
    await closed;
  }
  const later = startAndExit(env, { prelude: afterQuietPeriod });
  expect(later.status, later.stderr).toBe(0);
  expect(existsSync(runDir)).toBe(false);
});
