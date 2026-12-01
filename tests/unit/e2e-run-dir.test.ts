/**
 * The e2e run dir (`tests/e2e/run-dir.ts`, PRD §12) is removed only by the process that
 * made it, or a later worker after the owner dies and no worker has it open.
 * Each case loads the module in a child process, the way the e2e runner does,
 * and checks what is left after that process exits: a run dir it made is gone, an inherited
 * one is untouched, and an empty or missing inherited path removes nothing. The e2e modules
 * the unit suite loads make no run dir at all, because a Vitest worker can end without
 * running the `exit` hook that would remove it.
 */

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { afterQuietPeriod, childEnv, startAndExit } from "../helpers/e2e-codex-owner.ts";
import { tempDir } from "../helpers/tmp.ts";

const runDirModule = resolve(import.meta.dirname, "../e2e/run-dir.ts");
const boundedStepsModule = resolve(import.meta.dirname, "../e2e/bounded-steps.ts");
const availabilityModule = resolve(import.meta.dirname, "../e2e/availability.ts");
// Give both workers time to start on CI and terminate a hung runner.
const runDirTestTimeoutMs = 15_000;

/** The run dir a child process used, given `inherited` in `ELWOOD_E2E_RUN_DIR`. */
function childRunDir(tmp: string, inherited?: string): string {
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp };
  if (inherited === undefined) delete env["ELWOOD_E2E_RUN_DIR"];
  else env["ELWOOD_E2E_RUN_DIR"] = inherited;
  const script = `import(${JSON.stringify(runDirModule)}).then((m) => console.log(m.e2eRunDir))`;
  const run = spawnSync(process.execPath, ["--no-warnings", "-e", script], {
    env,
    encoding: "utf8",
  });
  if (run.status !== 0) throw new Error(`run-dir child exited ${run.status}: ${run.stderr}`);
  return run.stdout.trim();
}

describe("e2e run dir", () => {
  test("a process that makes the run dir removes it when it exits", () => {
    const tmp = tempDir("run-dir-own-");
    const made = childRunDir(tmp);
    expect(made.startsWith(join(tmp, "elwood_e2e_run-"))).toBe(true);
    expect(existsSync(made)).toBe(false);
    expect(readdirSync(tmp)).toEqual([]);
  });

  test("a worker that inherits the run dir uses it and leaves it to its maker", () => {
    const tmp = tempDir("run-dir-inherit-");
    const runner = tempDir("run-dir-runner-");
    writeFileSync(join(runner, "availability.json"), "{}");
    expect(childRunDir(tmp, runner)).toBe(runner);
    expect(readdirSync(runner)).toEqual(["availability.json"]);
    expect(readdirSync(tmp)).toEqual([]);
  });

  test("the e2e runner shares one CLI availability probe across test files", () => {
    const tmp = tempDir("run-dir-suite-");
    const fixture = tempDir("run-dir-fixture-");
    const probes = join(fixture, "probes");
    const shell = join(fixture, "login-shell");
    const codex = join(fixture, "codex");
    writeFileSync(
      shell,
      '#!/bin/sh\nprintf "probe\\n" >> "$ELWOOD_TEST_LOGIN_PROBES"\nexec /bin/sh -c "$4"\n',
      { mode: 0o700 },
    );
    writeFileSync(codex, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    const worker = `
      import { equal } from "node:assert/strict";
      import { syncBuiltinESMExports } from "node:module";
      import os from "node:os";
      import { test } from "node:test";
      const user = os.userInfo();
      os.userInfo = () => ({ ...user, shell: ${JSON.stringify(shell)} });
      syncBuiltinESMExports();
      const { resolvedAgentProgramPath } = await import(${JSON.stringify(availabilityModule)});
      test("resolves the fixture CLI", () => {
        equal(resolvedAgentProgramPath("codex"), ${JSON.stringify(codex)});
      });
    `;
    const workers = [join(fixture, "first.test.mjs"), join(fixture, "second.test.mjs")];
    for (const path of workers) writeFileSync(path, worker);

    const manifest = readFileSync(resolve(import.meta.dirname, "../../package.json"), "utf8");
    const runDirOption = /--(?:import|test-global-setup)(?= \.\/tests\/e2e\/run-dir\.ts)/.exec(
      manifest,
    )?.[0];
    if (runDirOption === undefined)
      throw new Error("test:e2e must configure the run directory module");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TMPDIR: tmp,
      PATH: `${fixture}${delimiter}${process.env["PATH"] ?? ""}`,
      ELWOOD_TEST_LOGIN_PROBES: probes,
    };
    delete env["ELWOOD_E2E_RUN_DIR"];
    delete env["ELWOOD_E2E_PRIVATE_HOMES"];
    const run = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "--test-reporter=tap",
        "--test-concurrency=1",
        runDirOption,
        runDirModule,
        "--test",
        ...workers,
      ],
      { env, encoding: "utf8", timeout: runDirTestTimeoutMs },
    );
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(run.stdout).toContain("# pass 2");
    expect(readFileSync(probes, "utf8")).toBe("probe\n");
    expect(readdirSync(tmp)).toEqual([]);
  });

  test("an empty or missing inherited path removes nothing and is never created", () => {
    const tmp = tempDir("run-dir-missing-");
    const missing = join(tempDir("run-dir-parent-"), "gone");
    for (const inherited of ["", missing]) {
      const made = childRunDir(tmp, inherited);
      expect(made).not.toBe(inherited); // the child made, and then removed, its own
      expect(existsSync(made)).toBe(false);
    }
    expect(existsSync(missing)).toBe(false);
    expect(readdirSync(tmp)).toEqual([]);
  });

  test("the bounded steps the unit suite loads make no run dir", () => {
    const tmp = tempDir("run-dir-steps-");
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp };
    delete env["ELWOOD_E2E_RUN_DIR"];
    // Lists the temp dir while the module is still loaded, before any exit hook runs.
    const script = `import(${JSON.stringify(boundedStepsModule)}).then(async () => {
      const { readdirSync } = await import("node:fs");
      console.log(JSON.stringify(readdirSync(${JSON.stringify(tmp)})));
    })`;
    const run = spawnSync(process.execPath, ["--no-warnings", "-e", script], {
      env,
      encoding: "utf8",
    });
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual([]);
  });
});

test("C-E2E-03 recovery waits for a surviving worker's inherited run directory", async () => {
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

  const worker = spawn(process.execPath, [...args, `${code}setInterval(() => {}, 1000);`], {
    env: { ...env, ELWOOD_E2E_RUN_DIR: runDir },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10_000,
  });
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
    const next = startAndExit(env, "", afterQuietPeriod);
    expect(next.status, next.stderr).toBe(0);
    expect(existsSync(runDir)).toBe(true);
    expect(worker.signalCode).toBeNull();
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
    await closed;
  }
  const later = startAndExit(env, "", afterQuietPeriod);
  expect(later.status, later.stderr).toBe(0);
  expect(existsSync(runDir)).toBe(false);
});
