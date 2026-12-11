/** Exercise the PRD §12 canary command against offline installers and isolated worker fixtures. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "ew-canary-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const helpers = join(dir, "tests/e2e/canary");
  mkdirSync(helpers, { recursive: true });
  cpSync(new URL("../../scripts/canary", import.meta.url), join(dir, "scripts/canary"), {
    recursive: true,
  });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(
    join(helpers, "cases.ts"),
    `export const canaryCases = [
    { id: "claude/one/on", agent: "claude" }, { id: "claude/two/off", agent: "claude" },
    { id: "codex/one", agent: "codex" }, { id: "codex/two", agent: "codex" },
    { id: "codex/three", agent: "codex" }, { id: "codex/four", agent: "codex" },
    { id: "codex/queued", agent: "codex" }
  ];`,
  );
  cpSync(new URL("./fixtures/canary/worker.mjs", import.meta.url), join(helpers, "worker.ts"));
  cpSync(new URL("./fixtures/canary/curl.mjs", import.meta.url), join(dir, "curl"));
  chmodSync(join(dir, "curl"), 0o700);
  cpSync(new URL("./fixtures/canary/npm.mjs", import.meta.url), join(dir, "npm"));
  chmodSync(join(dir, "npm"), 0o700);
  const seed = join(dir, "seed");
  mkdirSync(seed);
  writeFileSync(join(seed, "auth.json"), "test auth");
  const run = (...args) =>
    spawnSync(process.execPath, ["scripts/canary/run.mjs", ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: 45000,
      env: {
        HOME: dir,
        PATH: `${dir}:${process.env.PATH}`,
        CODEX_HOME: seed,
        GITHUB_OUTPUT: join(dir, "outputs"),
        SLACK_WEBHOOK_URL: "fake",
        CLAUDE_CODE_OAUTH_TOKEN: "fixture",
        ELWOOD_CANARY_CLAUDE_VERSION: "2.0.1",
      },
    });
  return { dir, run };
}

test("C-E2E-57 the canary runs cases in parallel, reports versions, and finishes the batch after failure", (t) => {
  const { dir, run } = fixture(t);
  writeFileSync(join(dir, "fail"), "");
  writeFileSync(join(dir, "rendezvous"), "");
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^claude 2\.0\.1$/mu);
  assert.match(result.stdout, /^codex 0\.1\.2$/mu);
  assert.doesNotMatch(result.stdout + result.stderr, /private output marker/u);
  for (const id of ["claude-one-on", "claude-two-off", "codex-one", "codex-two"])
    assert.ok(existsSync(join(dir, id)), id);
  assert.match(result.stdout + result.stderr, /FAIL claude\/one\/on \(decision smoke\)/u);
  assert.match(result.stdout, /PASS codex\/queued/u);
  assert.match(result.stdout, /FAIL claude\/two\/off \(survey\)/u);
  assert.match(result.stdout, /FAIL codex\/two \(worker startup or teardown\)/u);
  assert.match(result.stdout + result.stderr, /PASS codex\/one/u);
});

test("a selected canary case passes and an unknown or skipped case fails", (t) => {
  const { dir, run } = fixture(t);
  const success = run("--case", "codex/one");
  assert.equal(success.status, 0, success.stdout + success.stderr);
  assert.ok(existsSync(join(dir, "codex-one")));
  assert.equal(existsSync(join(dir, "codex-two")), false);
  assert.equal(run("--case", "missing").status, 1);
  writeFileSync(join(dir, "skip"), "");
  const skipped = run("--case", "codex/one");
  assert.equal(skipped.status, 1);
  assert.match(skipped.stdout, /FAIL codex\/one \(skipped\)/u);
});

test("a candidate verification shard runs only its share of the selected CLI", (t) => {
  const { dir, run } = fixture(t);
  const result = run("--agent", "claude", "--shard", "2/2");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(join(dir, "claude-two-off")));
  for (const name of ["claude-one-on", "codex-one", "codex-two"])
    assert.equal(existsSync(join(dir, name)), false);
});

test("a corrupt native release fails before any scenario runs", (t) => {
  const { dir, run } = fixture(t);
  writeFileSync(join(dir, "corrupt"), "");
  const result = run("--agent", "claude");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /FAIL claude CLI installation or version check/u);
  assert.equal(existsSync(join(dir, "claude-one-on")), false);
});

test("the native installer bounds each response and removes an incomplete binary", (t) => {
  const { dir } = fixture(t);
  for (const mode of [
    "large-version",
    "large-manifest",
    "invalid-size",
    "long-body",
    "short-body",
  ]) {
    writeFileSync(join(dir, "download-mode"), mode);
    const root = join(dir, mode);
    mkdirSync(root);
    const install = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import {install} from "./scripts/canary/install.mjs"; await install("claude",process.argv[1]);',
        root,
      ],
      {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: `${dir}:${process.env.PATH}` },
      },
    );
    assert.equal(install.status, 1, mode);
    assert.equal(existsSync(join(root, "claude", "claude")), false, mode);
  }
});
