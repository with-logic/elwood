/** Keep e2e homes while a nested entry changes or a complete scan is unavailable (C-E2E-40). */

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
  // This file is five hours old at the first sweep and seven hours old at the second.
  const changedAt = new Date(Date.now() + 2 * 60 * 60_000);
  utimesSync(file, changedAt, changedAt);

  const held = startAndExit(env, { prelude: afterQuietPeriod });
  expect(held.status, held.error?.message ?? held.stderr).toBe(0);
  expect(existsSync(file)).toBe(true);

  const nowQuiet = "Date.now = () => new Date().getTime() + 9 * 60 * 60_000;";
  const swept = startAndExit(env, { prelude: nowQuiet });
  expect(swept.status, swept.error?.message ?? swept.stderr).toBe(0);
  expect(existsSync(home)).toBe(false);
});

test.each([
  {
    operation: "open-file",
    command: 'path.endsWith("/lsof") && args[1] === "+D"',
    reason: "open-file",
  },
  {
    operation: "process-table",
    command: 'path === "/bin/ps" && args[0] === "-A"',
    reason: "scratch process",
  },
])("C-E2E-40 an incomplete $operation scan keeps candidates and warns once", ({
  command,
  reason,
}) => {
  const env = childEnv(tempDir("e2e-codex-scan-"));
  const homes = [abandonHome(env), abandonHome(env)];
  const fault = `
    import childProcess from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const originalSpawn = childProcess.spawnSync;
    childProcess.spawnSync = (path, args, options) => ${command}
      ? { status: 1, stdout: "", stderr: "fixture scan incomplete" }
      : originalSpawn(path, args, options);
    syncBuiltinESMExports();
  `;
  const held = startAndExit(env, { prelude: afterQuietPeriod + fault });
  expect(held.status, held.error?.message ?? held.stderr).toBe(0);
  expect(held.stderr.trim()).toBe(
    `Could not verify or reclaim abandoned e2e scratch. Could not complete the ${reason} scan.`,
  );
  for (const home of homes) expect(existsSync(home)).toBe(true);
});
