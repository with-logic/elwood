/** Private CLI homes across real child and shell boundaries (PRD §12, C-E2E-04/22/23/24). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Both tests check the worker and its cleanup.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { tree, userConfig } from "../helpers/claude-home-child.ts";
import {
  fixtureClosedFilesPrelude,
  fixtureEnvironmentScanPrelude,
} from "../helpers/e2e-fixture-environments.ts";
import { fakeKeychain } from "../helpers/fake-keychain.ts";
import { tempDir } from "../helpers/tmp.ts";

const worker = resolve(import.meta.dirname, "../helpers/e2e-home-launch.ts");

function runWorker(scenario: "homes" | "redirect") {
  const home = tempDir("home-launch-user-");
  const tmp = tempDir("home-launch-tmp-");
  const workspace = tempDir("home-launch-project-");
  const codex = join(home, ".codex");
  mkdirSync(codex);
  const auth = join(codex, "auth.json");
  writeFileSync(auth, '{"fixture":"codex login"}');
  chmodSync(auth, 0o644);
  writeFileSync(join(codex, "config.toml"), 'model = "user-setting"\n');
  userConfig(join(home, ".claude"), join(home, ".claude.json"));
  const entries = readdirSync(home, { recursive: true }).sort();
  const before = tree(home);
  const times = Object.fromEntries(
    Object.keys(before).map((name) => [name, statSync(join(home, name)).mtimeMs]),
  );
  // A private worker owns all the CLI homes it creates. Unrelated processes cannot hold them.
  const source = [
    fixtureEnvironmentScanPrelude(),
    fixtureClosedFilesPrelude(),
    `await import(${JSON.stringify(worker)});`,
  ].join("\n");
  const run = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", source], {
    cwd: workspace,
    env: {
      HOME: home,
      TMPDIR: tmp,
      PATH: "/usr/bin:/bin",
      ELWOOD_E2E_SECURITY_BIN: fakeKeychain().bin,
      HOME_TEST_SCENARIO: scenario,
    },
    encoding: "utf8",
    timeout: 10_000,
  });
  expect(run.error).toBeUndefined();
  expect(run.status, run.stderr).toBe(0);
  expect(readdirSync(home, { recursive: true }).sort()).toEqual(entries);
  expect(tree(home)).toEqual(before);
  expect(statSync(auth).mode & 0o777).toBe(0o644);
  for (const [name, time] of Object.entries(times))
    expect(statSync(join(home, name)).mtimeMs).toBe(time);
  expect(readdirSync(tmp)).toEqual([]);
  return workspace;
}

test("C-E2E-04 C-E2E-22 C-E2E-23 private login copies route shell writes away from the source homes and are removed at exit", () => {
  const workspace = runWorker("homes");
  const custom = join(workspace, "nested", "custom-home");
  expect(readFileSync(join(custom, "config.toml"), "utf8")).toBe('model = "test-model"\n');
  expect(readFileSync(join(custom, "auth.json"), "utf8")).toBe('{"fixture":"codex login"}');
  expect(statSync(custom).mode & 0o777).toBe(0o700);
  expect(statSync(join(custom, "auth.json")).mode & 0o777).toBe(0o600);
});

test("C-E2E-24 public Claude startup refuses a profile that redirects its private config directory", () => {
  const workspace = runWorker("redirect");
  expect(readdirSync(join(workspace, "elsewhere"))).toEqual([]);
  expect(existsSync(join(workspace, "claude-ran"))).toBe(false);
});
