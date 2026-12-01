/** Prevent fixture credential copies without a verified scratch owner (PRD §12, C-E2E-40). */

import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { runChild, userConfig } from "../helpers/claude-home-child.ts";
import { childEnv, startAndExit } from "../helpers/e2e-codex-owner.ts";
import { tempDir } from "../helpers/tmp.ts";

const unavailableOwner = `
  import childProcess from "node:child_process";
  import { syncBuiltinESMExports } from "node:module";
  const originalSpawn = childProcess.spawnSync;
  childProcess.spawnSync = (path, args, options) =>
    path === "/bin/ps" && args.includes("lstart=")
      ? { status: null, stdout: "", error: new Error("fixture owner probe unavailable") }
      : originalSpawn(path, args, options);
  syncBuiltinESMExports();
`;

test("C-E2E-40 a Codex worker cannot seed a login when the owner probe fails", () => {
  const tmp = tempDir("e2e-unverified-codex-");
  const user = tempDir("e2e-unverified-codex-user-");
  writeFileSync(join(user, "auth.json"), '{"fixture":"login"}', { mode: 0o600 });
  const worker = startAndExit(childEnv(tmp, user), "", unavailableOwner);
  expect(worker.status, worker.error?.message ?? worker.stderr).toBe(1);
  expect(worker.stderr).toContain("Could not verify the e2e scratch owner");
  expect(readdirSync(tmp)).toEqual([]);
});

test("C-E2E-40 a Claude worker cannot seed a login when the owner probe fails", () => {
  const tmp = tempDir("e2e-unverified-claude-");
  const user = tempDir("e2e-unverified-claude-user-");
  userConfig(user);
  const worker = runChild({ TMPDIR: tmp, CLAUDE_CONFIG_DIR: user }, undefined, unavailableOwner);
  expect(worker.status, worker.error?.message ?? worker.stderr).toBe(1);
  expect(worker.stderr).toContain("Could not verify the e2e scratch owner");
  expect(readdirSync(tmp)).toEqual([]);
});
