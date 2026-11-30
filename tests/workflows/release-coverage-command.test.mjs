/** Run the release coverage steps and real verifier against an offline GitHub CLI fixture. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runStep } from "./release-fixture.mjs";

const repo = "fixture/elwood";
const sha = "a".repeat(40);
const root = fileURLToPath(new URL("../../", import.meta.url));
const runId = 312;
const success = { status: "completed", conclusion: "success" };
const runs = {
  workflow_runs: [
    {
      id: runId,
      run_attempt: 1,
      path: ".github/workflows/ci.yml",
      event: "push",
      head_branch: "main",
      head_sha: sha,
      head_repository: { full_name: repo },
      ...success,
    },
  ],
};
const jobs = {
  jobs: ["macos", "ubuntu"].map((os) => ({
    name: `check (${os}-latest)`,
    run_id: runId,
    head_sha: sha,
    ...success,
    steps: [{ name: "Enforce full coverage", ...success }],
  })),
};

function runVerifier(t, mode) {
  const scratch = mkdtempSync(join(tmpdir(), "elwood-release-coverage-command-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const output = join(scratch, "output");
  writeFileSync(output, "");
  writeFileSync(
    join(scratch, "gh"),
    `#!/usr/bin/env node
const assert = require("node:assert/strict");
const args = process.argv.slice(2);
assert.equal(process.env.GH_TOKEN, "fixture-token");
assert.deepEqual(args.slice(0, 3), ["api", "--method", "GET"]);
if (process.env.FIXTURE_MODE === "denied") {
  process.stderr.write("raw fixture diagnostic (HTTP 401)\\n");
  process.exit(1);
}
if (args[3] === "repos/${repo}/actions/workflows/ci.yml/runs") {
  assert.deepEqual(args.slice(4), ["-f", "event=push", "-f", "branch=main", "-f", "head_sha=${sha}"]);
  process.stdout.write(JSON.stringify(${JSON.stringify(runs)}));
} else {
  assert.deepEqual(args.slice(3), ["repos/${repo}/actions/runs/${runId}/attempts/1/jobs", "-f", "per_page=100"]);
  process.stdout.write(JSON.stringify(${JSON.stringify(jobs)}));
}
`,
    { mode: 0o700 },
  );
  const run = runStep("name: Verify full coverage for the release commit", {
    cwd: root,
    env: {
      GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: repo,
      FIXTURE_MODE: mode,
      PATH: `${scratch}:${process.env.PATH}`,
    },
    expressions: { "github.token": "fixture-token", "github.sha": sha },
  });
  return { run, output: readFileSync(output, "utf8") };
}

function build(coveredCommit) {
  return runStep("name: Verify the release commit's CI and build", {
    cwd: root,
    expressions: {
      "needs.verify-ci.outputs.commit": coveredCommit,
      "needs.secret-scan.outputs.commit": sha,
    },
    prelude: 'npm() { [ "$*" = "run build" ] && printf "built\\n"; }',
  });
}

test("the workflow verifier uses the real command and the publisher builds its exact SHA", (t) => {
  const { run, output } = runVerifier(t, "success");
  assert.equal(run.status, 0, run.stderr);
  assert.equal(output, `commit=${sha}\n`);
  assert.match(run.stdout, new RegExp(`CI run ${runId} verified full coverage`, "u"));
  const result = build(sha);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "built\n");
});

test("an API denial emits no coverage output and the publisher stops without a build", (t) => {
  const { run, output } = runVerifier(t, "denied");
  assert.equal(run.status, 1);
  assert.equal(run.stderr, "GitHub CLI could not read the CI run.\n");
  assert.equal(output, "");
  const result = build("");
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /built/u);
});

test("a different covered SHA cannot authorize the release build", () => {
  const result = build("b".repeat(40));
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /built/u);
});
