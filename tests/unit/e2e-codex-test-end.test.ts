/** Exercise scratch retention after node:test's real file sweep with isolated CLI homes (C-E2E-03). */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { fakeKeychain } from "../helpers/fake-keychain.ts";
import { tempDir } from "../helpers/tmp.ts";

test("C-E2E-03 confirmed Codex cleanup removes scratch and unconfirmed cleanup survives the file sweep", () => {
  const home = tempDir("end-codex-test-home-");
  const worker = fileURLToPath(
    new URL("../fixtures/e2e-cleanup/codex-test-end.ts", import.meta.url),
  );
  const result = spawnSync(
    process.execPath,
    ["--no-warnings", "--test", "--test-reporter=tap", worker],
    {
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        TMPDIR: tempDir("end-codex-test-tmp-"),
        CODEX_HOME: join(home, ".codex"),
        CLAUDE_CONFIG_DIR: join(home, ".claude"),
        ELWOOD_E2E_SECURITY_BIN: fakeKeychain().bin,
      },
      encoding: "utf8",
      timeout: 15_000,
    },
  );
  if (result.error) throw result.error;
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toMatch(/^# pass 7$/m);
  expect(result.stdout).toMatch(/^# skipped 0$/m);
});
