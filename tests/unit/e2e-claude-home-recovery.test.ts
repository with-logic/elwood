/** Reclaim a private Claude login copy after its e2e worker dies (PRD §12, C-E2E-40). */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { parseSeen, runChild, tree, userConfig } from "../helpers/claude-home-child.ts";
import { fixtureClosedFilesPrelude } from "../helpers/e2e-fixture-environments.ts";
import { tempDir } from "../helpers/tmp.ts";

test("C-E2E-40 a later worker reclaims an abandoned private Claude login", () => {
  const user = tempDir("claude-home-recovery-user-");
  userConfig(user);
  const before = tree(user);
  const env = {
    HOME: tempDir("claude-home-recovery-home-"),
    TMPDIR: tempDir("claude-home-recovery-tmp-"),
    CLAUDE_CONFIG_DIR: user,
  };
  const abandoned = runChild(env, { scenario: "abandoned" });
  expect(abandoned.signal, abandoned.stderr).toBe("SIGKILL");
  const { dir: configDir, claudeTemp } = parseSeen(abandoned.stdout);
  const tempOwnershipRoot = dirname(claudeTemp);
  const login = join(configDir, ".credentials.json");
  expect(existsSync(login)).toBe(true);
  expect(existsSync(claudeTemp)).toBe(true);

  const prelude = fixtureClosedFilesPrelude();
  const recent = runChild(env, { prelude });
  expect(recent.status, recent.stderr).toBe(0);
  expect(recent.stderr).toBe("");
  expect(existsSync(login)).toBe(true);
  expect(existsSync(claudeTemp)).toBe(true);

  const later = runChild(env, { scenario: "after-quiet-period", prelude });
  expect(later.status, later.stderr).toBe(0);
  expect(existsSync(configDir), later.stderr).toBe(false);
  expect(existsSync(tempOwnershipRoot)).toBe(false);
  expect(tree(user)).toEqual(before);
});
