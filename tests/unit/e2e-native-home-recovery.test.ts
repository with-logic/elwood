/** Reclaim login copies in abandoned native CLI proof homes (PRD §12, C-E2E-40). */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test } from "vitest";
import { type OwnedScratchPrefix, ownedScratchPrefixes } from "../e2e/scratch-ownership/layout.ts";
import { runChild, userConfig } from "../helpers/claude-home-child.ts";
import { afterQuietPeriod, childEnv, startAndExit } from "../helpers/e2e-codex-owner.ts";
import { fakeKeychain } from "../helpers/fake-keychain.ts";
import { tempDir } from "../helpers/tmp.ts";

const ownership = new URL("../e2e/scratch-ownership/index.ts", import.meta.url).href;
const scratch = new URL("../e2e/scratch.ts", import.meta.url).href;
const firstLaunch = new URL("../e2e/claude-first-launch.ts", import.meta.url).href;

// These cases exercise each producer's recovery wiring after a real worker dies.
// The default-home cases exercise the actual open-file scan, including a live holder.
const noOpenFixtureFiles = `
  import childProcess from "node:child_process";
  import { syncBuiltinESMExports } from "node:module";
  const originalSpawn = childProcess.spawnSync;
  childProcess.spawnSync = (path, args, options) =>
    path.endsWith("/lsof") && args[1] === "+D"
      ? { status: 1, stdout: "", stderr: "" }
      : originalSpawn(path, args, options);
  syncBuiltinESMExports();
`;
const afterQuietWithClosedFiles = afterQuietPeriod + noOpenFixtureFiles;

function abandonFixtures(tmp: string, prefixes: readonly OwnedScratchPrefix[]) {
  const probe = `
    import { mkdtempSync, writeFileSync, writeSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    import { markScratchOwner } from ${JSON.stringify(ownership)};
    for (const prefix of ${JSON.stringify(prefixes)}) {
      const root = mkdtempSync(join(tmpdir(), prefix));
      markScratchOwner(root);
      writeFileSync(join(root, "synthetic-login"), "fixture", { mode: 0o600 });
      writeSync(1, root + "\\n");
    }
    process.kill(process.pid, "SIGKILL");
  `;
  return spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", probe], {
    env: { ...process.env, TMPDIR: tmp },
    encoding: "utf8",
    timeout: 10_000,
  });
}

test.each([
  {
    agent: "codex",
    prefixes: [
      ownedScratchPrefixes.codexQuestions,
      ownedScratchPrefixes.codexResponse,
      ownedScratchPrefixes.codexUpdate,
    ],
    sweep: (tmp: string) => startAndExit(childEnv(tmp), { prelude: afterQuietWithClosedFiles }),
  },
  {
    agent: "claude",
    prefixes: [ownedScratchPrefixes.claudeQuestions],
    sweep: (tmp: string) =>
      runChild(
        {
          TMPDIR: tmp,
          HOME: tempDir("native-proof-home-"),
          CLAUDE_CONFIG_DIR: tempDir("native-proof-config-"),
        },
        { scenario: "after-quiet-period", prelude: noOpenFixtureFiles },
      ),
  },
] as const)("C-E2E-40 $agent worker reclaims abandoned native proof login copies", ({
  prefixes,
  sweep,
}) => {
  const tmp = tempDir("native-recovery-");
  const abandoned = abandonFixtures(tmp, prefixes);
  expect(abandoned.signal, abandoned.stderr).toBe("SIGKILL");
  const owned = abandoned.stdout.trim().split("\n");
  expect(owned).toHaveLength(prefixes.length);
  for (const root of owned) expect(existsSync(join(root, "synthetic-login"))).toBe(true);
  const ownerless = mkdtempSync(join(tmp, prefixes[0]));
  const survivor = sweep(tmp);
  expect(survivor.status, survivor.error?.message ?? survivor.stderr).toBe(0);
  expect(readdirSync(tmp)).toEqual([basename(ownerless)]);
});

test("C-E2E-40 reclaim actual project and private launch roots after worker death", () => {
  const tmp = tempDir("launch-scratch-");
  const codexUser = tempDir("launch-codex-user-");
  writeFileSync(join(codexUser, "auth.json"), "synthetic-login", { mode: 0o600 });
  const claudeUser = tempDir("launch-claude-user-");
  userConfig(claudeUser);
  const claudeEnv = {
    HOME: tempDir("launch-user-home-"),
    TMPDIR: tmp,
    ELWOOD_E2E_USER_CLAUDE_CONFIG_DIR: claudeUser,
    ELWOOD_E2E_USER_CLAUDE_STORAGE_SETTING: "",
    ELWOOD_E2E_SECURITY_BIN: fakeKeychain().bin,
  };
  const codexEnv = childEnv(tmp, codexUser);
  const code = `
    import { writeSync } from "node:fs";
    import { makeProject, sandboxedCodexHome } from ${JSON.stringify(scratch)};
    import { firstLaunch } from ${JSON.stringify(firstLaunch)};
    const codex = makeProject("codex");
    const claude = makeProject("claude");
    const codexHome = sandboxedCodexHome(codex, "");
    const claudeHome = firstLaunch();
    for (const root of [codex.cwd, claude.cwd, codexHome.home, claudeHome.env.CLAUDE_CONFIG_DIR]) {
      writeSync(1, root + "\\n");
    }
    process.kill(process.pid, "SIGKILL");
  `;
  const worker = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], {
    env: { ...codexEnv, ...claudeEnv },
    encoding: "utf8",
    timeout: 10_000,
  });
  expect(worker.signal, worker.stderr).toBe("SIGKILL");
  const roots = worker.stdout.trim().split("\n");
  expect(roots).toHaveLength(4);
  expect(roots.map((root) => existsSync(root))).toEqual([true, true, true, true]);
  const codex = startAndExit(codexEnv, { prelude: afterQuietWithClosedFiles });
  expect(codex.status, codex.error?.message ?? codex.stderr).toBe(0);
  const claude = runChild(claudeEnv, {
    scenario: "after-quiet-period",
    prelude: noOpenFixtureFiles,
  });
  expect(claude.status, claude.error?.message ?? claude.stderr).toBe(0);
  expect(roots.map((root) => existsSync(root))).toEqual([false, false, false, false]);
});

test("C-E2E-40 a native loopback sweep uses its short root outside the worker TMPDIR", () => {
  const shortRoot = tempDir("loopback-recovery-");
  const abandoned = abandonFixtures(shortRoot, [ownedScratchPrefixes.claudeLoopback]);
  expect(abandoned.signal, abandoned.stderr).toBe("SIGKILL");
  const owned = abandoned.stdout.trim();
  expect(existsSync(owned)).toBe(true);
  const workerTmp = tempDir("loopback-worker-");
  const swept = startAndExit(childEnv(workerTmp), {
    prelude: afterQuietPeriod,
    body: `const { ownedScratchPrefixes, sweepAbandonedScratch } = await import(${JSON.stringify(ownership)});
     sweepAbandonedScratch([ownedScratchPrefixes.claudeLoopback], ${JSON.stringify(shortRoot)});`,
  });
  expect(swept.status, swept.error?.message ?? swept.stderr).toBe(0);
  expect(existsSync(owned)).toBe(false);
});
