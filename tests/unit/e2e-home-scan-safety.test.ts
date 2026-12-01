/** Keep e2e homes while a nested entry changes or a complete scan is unavailable (C-E2E-40). */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  abandonHome,
  afterQuietPeriod,
  childEnv,
  startAndExit,
} from "../helpers/e2e-codex-owner.ts";
import { tempDir } from "../helpers/tmp.ts";

test("C-E2E-40 a recently changed nested file holds an otherwise quiet abandoned home", () => {
  const env = childEnv(tempDir("e2e-codex-nested-"));
  const home = abandonHome(env);
  const nested = join(home, "nested");
  mkdirSync(nested);
  const file = join(nested, "recent");
  writeFileSync(file, "fixture");
  const changedAt = new Date(Date.now() + 2 * 60 * 60_000);
  utimesSync(file, changedAt, changedAt);

  const held = startAndExit(env, "", afterQuietPeriod);
  expect(held.status, held.error?.message ?? held.stderr).toBe(0);
  expect(existsSync(file)).toBe(true);

  const nowQuiet = "Date.now = () => new Date().getTime() + 9 * 60 * 60_000;";
  const swept = startAndExit(env, "", nowQuiet);
  expect(swept.status, swept.error?.message ?? swept.stderr).toBe(0);
  expect(existsSync(home)).toBe(false);
});

test("C-E2E-40 an incomplete open-file scan keeps candidates and warns once", () => {
  const env = childEnv(tempDir("e2e-codex-scan-"));
  const homes = [abandonHome(env), abandonHome(env)];
  const fault = `
    import childProcess from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const originalSpawn = childProcess.spawnSync;
    childProcess.spawnSync = (path, args, options) => path.endsWith("/lsof")
      ? { status: 1, stdout: "", stderr: "fixture scan incomplete" }
      : originalSpawn(path, args, options);
    syncBuiltinESMExports();
  `;
  const held = startAndExit(env, "", afterQuietPeriod + fault);
  expect(held.status, held.error?.message ?? held.stderr).toBe(0);
  expect(held.stderr.trim()).toBe("Could not verify or reclaim abandoned e2e scratch.");
  for (const home of homes) expect(existsSync(home)).toBe(true);
});

test.each([
  "command",
  "descriptor",
  "environment",
] as const)("C-E2E-40 recovery keeps a home a live process references by %s", async (reference) => {
  const tmp = tempDir("e2e-codex-process-");
  const env = childEnv(tmp);
  const abandoned = abandonHome(env);
  const args = [
    "--input-type=module",
    "-e",
    `import { openSync } from "node:fs";
     if (process.env["ELWOOD_FIXTURE_FILE"]) openSync(process.env["ELWOOD_FIXTURE_FILE"], "r");
     console.log("ready");
     setInterval(() => {}, 1000);`,
    ...(reference === "command" ? [abandoned] : []),
  ];
  const owned = spawn(process.execPath, args, {
    env: {
      ...process.env,
      ...(reference === "descriptor"
        ? { ELWOOD_FIXTURE_FILE: join(abandoned, "synthetic-state") }
        : {}),
      ...(reference === "environment" ? { CODEX_HOME: abandoned } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(owned, "close");
  try {
    await Promise.race([
      once(owned.stdout, "data"),
      closed.then(([status]) => {
        throw new Error(`fixture exited ${status} before reaching ready`);
      }),
    ]);
    const next = startAndExit(env, "", afterQuietPeriod);
    expect(next.status, next.error?.message ?? next.stderr).toBe(0);
    expect(existsSync(abandoned)).toBe(true);
    expect(owned.signalCode).toBeNull();
  } finally {
    if (owned.exitCode === null && owned.signalCode === null) owned.kill("SIGKILL");
    await closed;
  }
  const swept = startAndExit(env, "", afterQuietPeriod);
  expect(swept.status, swept.error?.message ?? swept.stderr).toBe(0);
  expect(existsSync(abandoned)).toBe(false);
});
