/** Exercise the PRD §12 canary command against offline installers and isolated worker fixtures. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { killIfCommandHas, processRows } from "../helpers/process-liveness.ts";

function fixture(t, script = "run.mjs") {
  const dir = mkdtempSync(join(tmpdir(), "ew-canary-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const helpers = join(dir, "tests/e2e/canary");
  mkdirSync(helpers, { recursive: true });
  cpSync(new URL("../../scripts/canary", import.meta.url), join(dir, "scripts/canary"), {
    recursive: true,
  });
  symlinkSync(
    new URL("../e2e/scratch-processes.ts", import.meta.url),
    join(helpers, "../scratch-processes.ts"),
  );
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  cpSync(new URL("./fixtures/canary/cases.mjs", import.meta.url), join(helpers, "cases.ts"));
  cpSync(new URL("./fixtures/canary/worker.mjs", import.meta.url), join(helpers, "worker.ts"));
  cpSync(new URL("./fixtures/canary/curl.mjs", import.meta.url), join(dir, "curl"));
  chmodSync(join(dir, "curl"), 0o700);
  cpSync(new URL("./fixtures/canary/npm.mjs", import.meta.url), join(dir, "npm"));
  chmodSync(join(dir, "npm"), 0o700);
  const seed = join(dir, "seed");
  mkdirSync(seed);
  writeFileSync(join(seed, "auth.json"), "test auth");
  const run = (...args) =>
    spawnSync(process.execPath, [`scripts/canary/${script}`, ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: 45000,
      env: {
        HOME: dir,
        TMPDIR: dir,
        PATH: `${dir}:${process.env.PATH}`,
        CODEX_HOME: seed,
        GITHUB_OUTPUT: join(dir, "outputs"),
        SLACK_WEBHOOK_URL: "fake",
        CLAUDE_CODE_OAUTH_TOKEN: "fixture",
        ELWOOD_CANARY_CLAUDE_VERSION: "2.0.1",
        ELWOOD_CANARY_CODEX_VERSION: "0.1.2",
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
  const outcomes = result.stdout.split("\n").filter((line) => /^(?:PASS|FAIL) /u.test(line));
  assert.deepEqual(outcomes.sort(), [
    "FAIL claude/one/on (decision smoke: missing hook/Stop)",
    "FAIL claude/startup-trust/off (survey: missing session-log record)",
    "FAIL codex/two (worker startup or teardown)",
    "PASS codex/four",
    "PASS codex/one",
    "PASS codex/queued",
    "PASS codex/three",
  ]);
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

test("C-E2E-57 the batch reports Claude workspace cleanup while a worker handle is still open", (t) => {
  const { dir, run } = fixture(t, "batch.mjs");
  writeFileSync(join(dir, "hold-workspace-open"), "");
  const result = run("--case", "claude/startup-trust/off");
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(
    result.stdout.trimEnd(),
    "claude 2.0.1\nFAIL claude/startup-trust/off (decision smoke: Claude workspace cleanup)",
  );
  assert.equal(existsSync(join(dir, "handle-expired")), false, "worker waited for its interval");
});

test("a failed worker's detached helper exits before its CLI home is removed", (t) => {
  const { dir, run } = fixture(t);
  writeFileSync(
    join(dir, "tests/e2e/canary/worker.ts"),
    `
    import { spawn } from "node:child_process";
    import { writeFileSync } from "node:fs";
    import test from "node:test";
    test("failed worker", () => {
      const marker = process.env.ELWOOD_CANARY_BINARY;
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", marker], {
        detached: true, stdio: "ignore"
      });
      writeFileSync("detached.json", JSON.stringify({ pid: child.pid, marker }));
      child.unref();
      throw new Error("fixture failure");
    });
  `,
  );
  const result = run("--case", "codex/one");
  assert.equal(result.status, 1);
  const { pid, marker } = JSON.parse(readFileSync(join(dir, "detached.json"), "utf8"));
  t.after(() => killIfCommandHas(pid, marker));
  assert.equal(
    processRows().some((row) => row.pid === pid && !row.stat.startsWith("Z")),
    false,
  );
  assert.equal(existsSync(marker), false);
});

test("a candidate verification shard runs only its share of the selected CLI", (t) => {
  const { dir, run } = fixture(t);
  const result = run("--agent", "claude", "--shard", "2/2");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(join(dir, "claude-startup-trust-off")));
  for (const name of ["claude-one-on", "codex-one", "codex-two"])
    assert.equal(existsSync(join(dir, name)), false);
});

test("a Codex binary reporting a different version fails before the worker starts", (t) => {
  const { dir, run } = fixture(t);
  writeFileSync(join(dir, "mismatched-codex"), "");
  const result = run("--case", "codex/one");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CLI version mismatch/u);
  assert.doesNotMatch(result.stdout + result.stderr, /private output marker/u);
  assert.equal(existsSync(join(dir, "codex-one")), false);
});

test("a corrupt native release fails before any scenario runs", (t) => {
  const { dir, run } = fixture(t);
  writeFileSync(join(dir, "corrupt"), "");
  const result = run("--agent", "claude");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Claude binary download or checksum/u);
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
