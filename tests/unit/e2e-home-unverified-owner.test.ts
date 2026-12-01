/** Prevent fixture credential copies without a verified scratch owner (PRD §12, C-E2E-40). */

import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { runChild, userConfig } from "../helpers/claude-home-child.ts";
import { childEnv, startAndExit } from "../helpers/e2e-codex-owner.ts";
import { tempDir } from "../helpers/tmp.ts";

const watchCredentialWrites = `
  import guardedFs from "node:fs";
  import { syncBuiltinESMExports as syncGuardedFs } from "node:module";
  const originalCopy = guardedFs.copyFileSync;
  const originalWrite = guardedFs.writeFileSync;
  guardedFs.copyFileSync = (source, target, options) => {
    if (typeof target === "string" && target.endsWith("/auth.json"))
      throw new Error("fixture attempted to copy an unverified login");
    return originalCopy(source, target, options);
  };
  guardedFs.writeFileSync = (path, data, options) => {
    if (typeof path === "string" && path.endsWith("/.credentials.json"))
      throw new Error("fixture attempted to write an unverified login");
    return originalWrite(path, data, options);
  };
  syncGuardedFs();
`;

const unavailableOwner =
  watchCredentialWrites +
  `
  import childProcess from "node:child_process";
  import { syncBuiltinESMExports } from "node:module";
  const originalSpawn = childProcess.spawnSync;
  childProcess.spawnSync = (path, args, options) =>
    path === "/bin/ps" && args.includes("stat=,lstart=")
      ? { status: null, stdout: "", error: new Error("fixture owner probe unavailable") }
      : originalSpawn(path, args, options);
  syncBuiltinESMExports();
`;

test("C-E2E-40 a Codex worker cannot seed a login when the owner probe fails", () => {
  const tmp = tempDir("e2e-unverified-codex-");
  const user = tempDir("e2e-unverified-codex-user-");
  writeFileSync(join(user, "auth.json"), '{"fixture":"login"}', { mode: 0o600 });
  const worker = startAndExit(childEnv(tmp, user), { prelude: unavailableOwner });
  expect(worker.status, worker.error?.message ?? worker.stderr).toBe(1);
  expect(worker.stderr).toContain("Could not verify the e2e scratch owner");
  expect(readdirSync(tmp)).toEqual([]);
});

test("C-E2E-40 a Claude worker cannot seed a login when the owner probe fails", () => {
  const tmp = tempDir("e2e-unverified-claude-");
  const user = tempDir("e2e-unverified-claude-user-");
  userConfig(user);
  const worker = runChild({ TMPDIR: tmp, CLAUDE_CONFIG_DIR: user }, { prelude: unavailableOwner });
  expect(worker.status, worker.error?.message ?? worker.stderr).toBe(1);
  expect(worker.stderr).toContain("Could not verify the e2e scratch owner");
  expect(readdirSync(tmp)).toEqual([]);
});

for (const agent of ["Codex", "Claude"] as const) {
  test(`C-E2E-40 ${agent} refuses a private temp root below a writable, non-sticky ancestor`, () => {
    const parent = tempDir("e2e-shared-home-owner-");
    const tmp = join(parent, "private");
    mkdirSync(tmp, { mode: 0o700 });
    const user = tempDir("e2e-shared-home-user-");
    chmodSync(parent, 0o777);
    try {
      let worker: ReturnType<typeof startAndExit>;
      if (agent === "Codex") {
        writeFileSync(join(user, "auth.json"), '{"fixture":"login"}', { mode: 0o600 });
        worker = startAndExit(childEnv(tmp, user), { prelude: watchCredentialWrites });
      } else {
        userConfig(user);
        worker = runChild(
          { TMPDIR: tmp, CLAUDE_CONFIG_DIR: user },
          { prelude: watchCredentialWrites },
        );
      }
      expect(worker.status, worker.error?.message ?? worker.stderr).toBe(1);
      expect(worker.stderr).toContain("another user could replace e2e scratch");
      expect(readdirSync(tmp)).toEqual([]);
    } finally {
      chmodSync(parent, 0o700);
    }
  });
}
