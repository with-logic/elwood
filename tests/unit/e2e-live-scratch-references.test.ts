/** Check real live process references to abandoned fixture homes (PRD §12, C-E2E-40). */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { parseSeen, runChild, userConfig } from "../helpers/claude-home-child.ts";
import {
  abandonHome,
  afterQuietPeriod,
  childEnv,
  startAndExit,
} from "../helpers/e2e-codex-owner.ts";
import { darwinRetryPrelude } from "../helpers/e2e-darwin-retry.ts";
import { fixtureClosedFilesPrelude } from "../helpers/e2e-fixture-environments.ts";
import { tempDir } from "../helpers/tmp.ts";

test.each([
  "command",
  "descriptor",
  "environment",
  "environment alias",
  "relative environment alias",
  "relative environment with unreadable cwd",
  "environment alias with assignment",
  ...(process.platform === "linux" ? ["unreadable environment"] : ["targeted Darwin retry"]),
] as const)("C-E2E-40 recovery keeps a home a live process references by %s", async (reference) => {
  const tmp = tempDir("e2e-codex-process-");
  const env = childEnv(tmp);
  const abandoned = abandonHome(env);
  const aliasDir = tempDir("e2e-codex-reference-alias-");
  const alias = join(aliasDir, reference.includes("assignment") ? "home SUFFIX=extra" : "home");
  if (
    reference.includes("alias") ||
    reference.includes("cwd") ||
    reference === "targeted Darwin retry"
  )
    symlinkSync(abandoned, alias);
  const refs = {
    environment: abandoned,
    "environment alias": alias,
    "relative environment alias": "home",
    "relative environment with unreadable cwd": "home",
    "environment alias with assignment": alias,
    "unreadable environment": abandoned,
    "targeted Darwin retry": alias,
  };
  const home = reference in refs ? refs[reference as keyof typeof refs] : undefined;
  const fileScan = reference === "descriptor" ? "" : fixtureClosedFilesPrelude();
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
    const cwdUnavailable = reference === "relative environment with unreadable cwd";
    const environmentFault = unreadable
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
    const cwdFault = cwdUnavailable
      ? `
      import hiddenCwdCommands from "node:child_process";
      import hiddenCwdFs from "node:fs";
      import { syncBuiltinESMExports as syncHiddenCwd } from "node:module";
      const scan = hiddenCwdCommands.spawnSync;
      hiddenCwdCommands.spawnSync = (command, args, options) =>
        command === "/usr/sbin/lsof" && args.includes("cwd") && args.includes("${owned.pid}")
          ? { status: 1, stdout: "", stderr: "unreadable-cwd-fixture-canary" }
          : scan(command, args, options);
      const read = hiddenCwdFs.readlinkSync;
      hiddenCwdFs.readlinkSync = (path, ...args) => {
        if (path === "/proc/${owned.pid}/cwd") throw new Error("unreadable-cwd-fixture-canary");
        return read(path, ...args);
      };
      syncHiddenCwd();
    `
      : "";
    const retry = reference === "targeted Darwin retry";
    const next = startAndExit(env, {
      prelude:
        afterQuietPeriod +
        fileScan +
        environmentFault +
        cwdFault +
        (retry ? darwinRetryPrelude(owned.pid) : ""),
      fixturePids: [owned.pid],
    });
    if (retry) expect(next.stdout).toContain("fixture targeted process reread");
    if (unreadable) {
      expect(next.stderr).toContain("Could not read a scratch process environment");
      expect(next.stderr).not.toContain("synthetic-private-process-canary");
    } else if (cwdUnavailable) {
      expect(next.stderr).toContain("Could not verify the process working directory");
      expect(next.stderr).not.toContain("unreadable-cwd-fixture-canary");
    } else {
      expect(next.stderr).toBe("");
    }
    expect(next.status, next.error?.message ?? next.stderr).toBe(0);
    expect(existsSync(abandoned)).toBe(true);
    expect(owned.signalCode).toBeNull();
  } finally {
    if (owned.exitCode === null && owned.signalCode === null) owned.kill("SIGKILL");
    await closed;
  }
  const swept = startAndExit(env, { prelude: afterQuietPeriod + fileScan });
  expect(swept.status, swept.error?.message ?? swept.stderr).toBe(0);
  expect(existsSync(abandoned), swept.stderr).toBe(false);
});

test("C-E2E-40 a live Claude config alias is detected without a scan warning", async () => {
  const tmp = tempDir("e2e-claude-alias-tmp-");
  const user = tempDir("e2e-claude-alias-user-");
  userConfig(user);
  const env = { TMPDIR: tmp, CLAUDE_CONFIG_DIR: user };
  const prelude = fixtureClosedFilesPrelude();
  const first = runChild(env, { scenario: "abandoned" });
  expect(first.signal, first.stderr).toBe("SIGKILL");
  const { dir } = parseSeen(first.stdout);
  const alias = join(tempDir("e2e-claude-alias-"), "config");
  symlinkSync(dir, alias);
  const worker = spawn(
    process.execPath,
    ["-e", 'console.log("ready"); setInterval(() => {}, 1000);'],
    {
      env: { ...process.env, CLAUDE_CONFIG_DIR: alias },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const closed = once(worker, "close");
  try {
    await Promise.race([
      once(worker.stdout, "data"),
      closed.then(([status]) => {
        throw new Error(`Claude fixture exited ${status} before ready`);
      }),
    ]);
    if (!worker.pid) throw new Error("Claude fixture did not start");
    const held = runChild(env, {
      scenario: "after-quiet-period",
      prelude,
      fixturePids: [worker.pid],
    });
    expect(held.status, held.error?.message ?? held.stderr).toBe(0);
    expect(held.stderr).toBe("");
    expect(existsSync(dir)).toBe(true);
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
    await closed;
  }
  const swept = runChild(env, { scenario: "after-quiet-period", prelude });
  expect(swept.status, swept.error?.message ?? swept.stderr).toBe(0);
  expect(existsSync(dir), swept.stderr).toBe(false);
});
