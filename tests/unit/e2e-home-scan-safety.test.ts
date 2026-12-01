/** Keep e2e homes while a nested entry changes or a complete scan is unavailable (C-E2E-40). */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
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

test.each([
  "command",
  "descriptor",
  "environment",
  "environment alias",
  "relative environment alias",
  ...(process.platform === "linux" ? ["unreadable environment"] : []),
] as const)("C-E2E-40 recovery keeps a home a live process references by %s", async (reference) => {
  const tmp = tempDir("e2e-codex-process-");
  const env = childEnv(tmp);
  const abandoned = abandonHome(env);
  const aliasDir = tempDir("e2e-codex-reference-alias-");
  const alias = join(aliasDir, "home");
  if (reference.includes("alias")) symlinkSync(abandoned, alias);
  const refs = {
    environment: abandoned,
    "environment alias": alias,
    "relative environment alias": "home",
    "unreadable environment": abandoned,
  };
  const home = reference in refs ? refs[reference as keyof typeof refs] : undefined;
  const args = [
    "--input-type=module",
    "-e",
    `import { openSync } from "node:fs";
     import { once } from "node:events";
     if (process.env["ELWOOD_FIXTURE_DESCRIPTOR"] === "1") {
       const [path] = await once(process.stdin, "data");
       openSync(String(path), "r");
     }
     console.log("ready");
     setInterval(() => {}, 1000);`,
    ...(reference === "command" ? [abandoned] : []),
  ];
  const owned = spawn(process.execPath, args, {
    cwd: aliasDir,
    env: {
      ...process.env,
      ...(reference === "descriptor" ? { ELWOOD_FIXTURE_DESCRIPTOR: "1" } : {}),
      ...(home ? { CODEX_HOME: home } : {}),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (reference === "descriptor") owned.stdin.end(join(abandoned, "synthetic-state"));
  const closed = once(owned, "close");
  try {
    await Promise.race([
      once(owned.stdout, "data"),
      closed.then(([status]) => {
        throw new Error(`fixture exited ${status} before reaching ready`);
      }),
    ]);
    if (!owned.pid) throw new Error("fixture did not start");
    const unreadable = reference === "unreadable environment";
    const fault = unreadable
      ? `
      import privateFs from "node:fs";
      import { syncBuiltinESMExports as syncPrivateFs } from "node:module";
      const originalRead = privateFs.readFileSync;
      privateFs.readFileSync = (path, options) => {
        if (path === "/proc/${owned.pid}/environ") {
          throw Object.assign(new Error("synthetic-private-process-canary"), { code: "EACCES" });
        }
        return originalRead(path, options);
      };
      syncPrivateFs();
    `
      : "";
    const next = startAndExit(env, { prelude: afterQuietPeriod + fault, fixturePids: [owned.pid] });
    if (unreadable) {
      expect(next.stderr).toContain("Could not read a scratch process environment");
      expect(next.stderr).not.toContain("synthetic-private-process-canary");
    }
    expect(next.status, next.error?.message ?? next.stderr).toBe(0);
    expect(existsSync(abandoned)).toBe(true);
    expect(owned.signalCode).toBeNull();
  } finally {
    if (owned.exitCode === null && owned.signalCode === null) owned.kill("SIGKILL");
    await closed;
  }
  const swept = startAndExit(env, { prelude: afterQuietPeriod });
  expect(swept.status, swept.error?.message ?? swept.stderr).toBe(0);
  expect(existsSync(abandoned)).toBe(false);
});
