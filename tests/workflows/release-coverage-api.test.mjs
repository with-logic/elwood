/** Exercise the GitHub CLI response and deadline handling used for release evidence. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fetchGitHubApi, RetryableGitHubApiError } from "../../scripts/release-github-api.mjs";
import { coverageJobNames, waitForReleaseCi } from "../../scripts/wait-for-release-ci.mjs";

const repository = "fixture/elwood";
const commit = "a".repeat(40);
const endpoint = `repos/${repository}/actions/workflows/ci.yml/runs`;

function fakeCli(t, script) {
  const directory = mkdtempSync(join(tmpdir(), "elwood-release-gh-"));
  const originalPath = process.env.PATH;
  t.after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    rmSync(directory, { recursive: true, force: true });
  });
  writeFileSync(join(directory, "gh"), `#!/usr/bin/env node\n${script}\n`, { mode: 0o700 });
  process.env.PATH = `${directory}:${originalPath ?? ""}`;
}

function apiFailure(t, status, headers = {}, body = {}) {
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
  const output = [`HTTP/2.0 ${status} Failure`, ...lines, "", JSON.stringify(body)].join("\r\n");
  fakeCli(t, `process.stdout.write(${JSON.stringify(output)}); process.exitCode = 1;`);
}

function request() {
  return fetchGitHubApi(endpoint, {}, 10_000);
}

for (const status of [408, 503]) {
  test(`the GitHub CLI HTTP ${status} response can be retried`, (t) => {
    apiFailure(t, status);
    assert.throws(request, {
      message: `GitHub HTTP ${status} while reading the CI run`,
      delayMs: 0,
    });
  });
}

test("the GitHub CLI respects the remaining request budget", (t) => {
  fakeCli(t, "setTimeout(() => {}, 1000);");
  assert.throws(() => fetchGitHubApi(endpoint, {}, 15), {
    message: "GitHub request timed out while reading the CI run",
    delayMs: 0,
  });
});

test("HTTP 429 honors Retry-After", (t) => {
  apiFailure(t, 429, { "rEtRy-AfTeR": "19" });
  assert.throws(request, {
    message: "GitHub rate limit (HTTP 429) while reading the CI run",
    delayMs: 19_000,
  });
});

test("HTTP 403 with exhausted quota honors the API reset time", (t) => {
  const start = Date.now();
  const reset = Math.floor(start / 1_000) + 40;
  apiFailure(t, 403, { "X-RateLimit-Remaining": 0, "X-RateLimit-Reset": reset });
  assert.throws(request, (error) => {
    assert(error instanceof RetryableGitHubApiError);
    assert.match(error.message, /rate limit \(HTTP 403\)/u);
    assert(error.delayMs >= reset * 1_000 - Date.now());
    assert(error.delayMs <= reset * 1_000 - start);
    return true;
  });
});

test("HTTP 403 with a secondary rate limit but no reset waits at least one minute", (t) => {
  apiFailure(t, 403, {}, { message: "You have exceeded a secondary rate limit. Private context." });
  assert.throws(request, {
    message: "GitHub rate limit (HTTP 403) while reading the CI run",
    delayMs: 60_000,
  });
});

test("ordinary HTTP 403 remains terminal and withholds the API body", (t) => {
  apiFailure(t, 403, { "X-RateLimit-Remaining": 100 }, { message: "Private forbidden diagnostic" });
  assert.throws(request, (error) => {
    assert(!(error instanceof RetryableGitHubApiError));
    assert.equal(error.message, "GitHub CLI could not read the CI run.");
    return true;
  });
});

test("persistent API failures respect the CI deadline and keep safe timing context", async () => {
  let elapsed = 0;
  const waits = [];
  const result = waitForReleaseCi(repository, commit, {
    now: () => elapsed,
    fetch() {
      throw new RetryableGitHubApiError("the CI run", "rate limit (HTTP 429)", 900_000);
    },
    wait(ms) {
      waits.push(ms);
      elapsed += ms;
    },
  });
  await assert.rejects(result, {
    message:
      "Timed out waiting for CI on the release commit. Last API failure: GitHub rate limit (HTTP 429) while reading the CI run.",
  });
  assert.deepEqual(waits, [900_000, 600_000]);
});

test("PR coverage runs on Ubuntu and release coverage checks every main-push platform", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  const matrices =
    /^ {8}os: &platforms \$\{\{ fromJSON\(github\.event_name == 'pull_request' && '([^']+)' \|\| '([^']+)'\) \}\}$/mu.exec(
      workflow,
    );
  assert(matrices);
  assert.deepEqual(JSON.parse(matrices[1]), ["ubuntu-latest"]);
  const checkJob = workflow.split(/^ {2}check:\s*$/mu)[1];
  assert.match(checkJob, /^ {4}name: check \(\$\{\{ matrix\.os \}\}\)$/mu);
  assert.match(checkJob, /^ {8}os: \*platforms$/mu);
  assert.deepEqual(
    [...coverageJobNames].sort(),
    JSON.parse(matrices[2])
      .map((platform) => `check (${platform})`)
      .sort(),
  );
});
