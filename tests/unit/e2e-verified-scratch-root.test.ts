/** Verify live home and temp paths through credential seeding (PRD §12, C-E2E-40). */

import { readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { parseSeen, runChild, userConfig } from "../helpers/claude-home-child.ts";
import { childEnv, startAndExit } from "../helpers/e2e-codex-owner.ts";
import { tempDir } from "../helpers/tmp.ts";

test("C-E2E-40 Claude keeps the verified temp root when the supplied alias changes", () => {
  const user = tempDir("e2e-claude-root-user-");
  userConfig(user);
  const first = tempDir("e2e-claude-root-first-");
  const second = tempDir("e2e-claude-root-second-");
  const alias = join(tempDir("e2e-claude-root-alias-"), "tmp");
  symlinkSync(first, alias);
  const changeAlias = `
    import aliasFs from "node:fs";
    import { syncBuiltinESMExports as syncAliasFs } from "node:module";
    const write = aliasFs.writeFileSync;
    aliasFs.writeFileSync = (path, ...args) => {
      if (typeof path === "string" && path.endsWith("/.credentials.json")) {
        aliasFs.unlinkSync(${JSON.stringify(alias)});
        aliasFs.symlinkSync(${JSON.stringify(second)}, ${JSON.stringify(alias)});
      }
      return write(path, ...args);
    };
    syncAliasFs();
  `;
  const result = runChild({ TMPDIR: alias, CLAUDE_CONFIG_DIR: user }, { prelude: changeAlias });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
  const seen = parseSeen(result.stdout);
  expect(dirname(seen.dir)).toBe(realpathSync(first));
  expect(dirname(dirname(seen.claudeTemp))).toBe(realpathSync(first));
  expect(realpathSync(alias)).toBe(realpathSync(second));
  expect(readdirSync(first)).toEqual([]);
  expect(readdirSync(second)).toEqual([]);
});

test("C-E2E-40 Codex seeds credentials in the canonical temp root through an alias", () => {
  const user = tempDir("e2e-codex-root-user-");
  const root = tempDir("e2e-codex-root-");
  const other = tempDir("e2e-codex-other-");
  const alias = join(tempDir("e2e-codex-root-alias-"), "tmp");
  symlinkSync(root, alias);
  const login = '{"fixture":"login"}';
  writeFileSync(join(user, "auth.json"), login, { mode: 0o600 });
  const swapAfterCapture = `
    import aliasFs from "node:fs";
    import { syncBuiltinESMExports as syncAliasFs } from "node:module";
    const copy = aliasFs.copyFileSync;
    aliasFs.copyFileSync = (source, target, ...args) => {
      if (target.endsWith("/auth.json")) {
        aliasFs.unlinkSync(${JSON.stringify(alias)});
        aliasFs.symlinkSync(${JSON.stringify(other)}, ${JSON.stringify(alias)});
      }
      return copy(source, target, ...args);
    };
    syncAliasFs();
  `;
  const result = startAndExit(childEnv(alias, user), {
    prelude: swapAfterCapture,
    body: `
      const { readFileSync } = await import("node:fs");
      writeSync(1, readFileSync(defaultCodexHome + "/auth.json"));
    `,
  });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
  const [home, copiedLogin] = result.stdout.split("\n");
  expect(home).toBeDefined();
  expect(dirname(home!)).toBe(realpathSync(root));
  expect(copiedLogin).toBe(login);
  expect(realpathSync(alias)).toBe(realpathSync(other));
  expect(readdirSync(root)).toEqual([]);
  expect(readdirSync(other)).toEqual([]);
});

for (const agent of ["Codex", "Claude"] as const) {
  test.each([
    { check: 1, name: "before seeding", writes: 0 },
    { check: 2, name: "after registration", writes: 1 },
  ])(`C-E2E-40 ${agent} rejects a changed directory $name`, ({ check, writes }) => {
    const tmp = tempDir("e2e-identity-check-");
    const user = tempDir("e2e-identity-user-");
    userConfig(user);
    writeFileSync(join(user, "auth.json"), '{"fixture":"login"}', { mode: 0o600 });
    const mismatch = `
      import identityFs from "node:fs";
      import { syncBuiltinESMExports as syncIdentityFs } from "node:module";
      const stat = identityFs.lstatSync;
      const copy = identityFs.copyFileSync;
      const write = identityFs.writeFileSync;
      let checks = 0;
      let loginWrites = 0;
      identityFs.lstatSync = (path, ...args) => {
        const result = stat(path, ...args);
        if (new Error().stack.includes("verifyScratchDirectory") && ++checks === ${check}) {
          result.ino += 1n;
        }
        return result;
      };
      identityFs.copyFileSync = (...args) => {
        if (args[1].endsWith("/auth.json")) loginWrites++;
        return copy(...args);
      };
      identityFs.writeFileSync = (...args) => {
        if (typeof args[0] === "string" && args[0].endsWith("/.credentials.json")) loginWrites++;
        return write(...args);
      };
      process.on("exit", () => identityFs.writeSync(2, "fixture-login-writes=" + loginWrites + "\\n"));
      syncIdentityFs();
    `;
    const result =
      agent === "Codex"
        ? startAndExit(childEnv(tmp, user), { prelude: mismatch })
        : runChild({ TMPDIR: tmp, CLAUDE_CONFIG_DIR: user }, { prelude: mismatch });
    expect(result.status, result.error?.message ?? result.stderr).toBe(1);
    expect(result.stderr).toContain("The private e2e scratch directory changed");
    expect(result.stderr).toContain(`fixture-login-writes=${writes}`);
    expect(readdirSync(tmp)).toEqual([]);
  });
}
