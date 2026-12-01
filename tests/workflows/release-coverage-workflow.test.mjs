/** A version-bump release consumes successful coverage of its own GitHub Actions source. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { RetryableGitHubApiError } from "../../scripts/release-github-api.mjs";
import { waitForReleaseCi } from "../../scripts/wait-for-release-ci.mjs";

const repository = "fixture/elwood";
const sha = "a".repeat(40);
const otherSha = "b".repeat(40);
const id = 123;
const ok = { status: "completed", conclusion: "success" };
const exact = {
  id,
  run_attempt: 1,
  path: ".github/workflows/ci.yml",
  event: "push",
  head_branch: "main",
  head_sha: sha,
  head_repository: { full_name: repository },
  ...ok,
};
const check = (platform) => ({
  name: `check (${platform}-latest)`,
  run_id: id,
  head_sha: sha,
  ...ok,
  steps: [{ name: "Enforce full coverage", ...ok }],
});
const mac = check("macos");
const ubuntu = check("ubuntu");

function fixture({
  runs = [[exact]],
  jobs = [mac, ubuntu],
  byAttempt = [jobs],
  jobsUnavailable = false,
} = {}) {
  let time = 0;
  const calls = [];
  const waits = [];
  const result = waitForReleaseCi(repository, sha, {
    fetch(endpoint, fields) {
      calls.push([endpoint, fields]);
      if (endpoint.endsWith("ci.yml/runs")) {
        const list = runs.length ? runs.shift() : [];
        if (list === undefined) throw new RetryableGitHubApiError("the CI run", "HTTP 503");
        return { workflow_runs: list };
      }
      if (jobsUnavailable) {
        jobsUnavailable = false;
        throw new RetryableGitHubApiError("coverage jobs", "request timed out");
      }
      const attempt = Number(/\/attempts\/(\d+)\/jobs$/u.exec(endpoint)?.[1]);
      return { jobs: byAttempt[attempt - 1] };
    },
    now: () => time,
    wait(ms) {
      waits.push(ms);
      time += ms;
    },
  });
  return { result, calls, waits };
}

test("waits for the exact version-bump source and verifies both of its coverage jobs", async () => {
  const { result, calls, waits } = fixture({
    runs: [
      [
        { ...exact, event: "pull_request" },
        { ...exact, head_sha: otherSha },
        { ...exact, head_branch: "another-branch" },
        { ...exact, path: ".github/workflows/another.yml" },
        { ...exact, head_repository: { full_name: "other/elwood" } },
      ],
      [{ ...exact, status: "in_progress", conclusion: null }],
      [exact],
    ],
  });
  assert.equal(await result, id);
  assert.deepEqual(waits, [10_000, 10_000]);
  const runLookup = [
    "repos/fixture/elwood/actions/workflows/ci.yml/runs",
    { event: "push", branch: "main", head_sha: sha },
  ];
  assert.deepEqual(calls, [
    runLookup,
    runLookup,
    runLookup,
    ["repos/fixture/elwood/actions/runs/123/attempts/1/jobs", { per_page: "100" }],
  ]);
});

test("times out with no exact source run", async () => {
  const { result, waits } = fixture({ runs: [] });
  await assert.rejects(result, /Timed out waiting for CI/u);
  assert.equal(
    waits.reduce((elapsed, delay) => elapsed + delay, 0),
    25 * 60_000,
  );
});

for (const [name, runs, reason] of [
  ["ambiguous", [[exact, { ...exact, id: id + 1 }]], /Multiple CI runs/u],
  ["failed", [[{ ...exact, conclusion: "failure" }]], /CI did not succeed/u],
  ["cancelled", [[{ ...exact, conclusion: "cancelled" }]], /CI did not succeed/u],
]) {
  test(`blocks release when the exact main run is ${name}`, async () => {
    const { result, calls } = fixture({ runs });
    await assert.rejects(result, reason);
    assert.equal(calls.length, 1);
  });
}

for (const [name, jobs] of [
  ["missing", [mac]],
  ["duplicated", [mac, ubuntu, ubuntu]],
  ["skipped", [mac, { ...ubuntu, conclusion: "skipped" }]],
  ["from another commit", [mac, { ...ubuntu, head_sha: otherSha }]],
  ["from another run", [mac, { ...ubuntu, run_id: id + 1 }]],
  ["without completed coverage", [mac, { ...ubuntu, steps: [] }]],
  [
    "with a different successful step",
    [mac, { ...ubuntu, steps: [{ name: "Set up job", ...ok }] }],
  ],
  [
    "with a skipped coverage step",
    [mac, { ...ubuntu, steps: [{ ...ubuntu.steps[0], conclusion: "skipped" }] }],
  ],
]) {
  test(`blocks release when a coverage job is ${name}`, async () => {
    await assert.rejects(fixture({ jobs }).result, /Release CI did not complete coverage/u);
  });
}

test("a selective rerun uses the latest result for each platform", async () => {
  const previousMac = { ...mac, conclusion: "failure" };
  const { result, calls } = fixture({
    runs: [[{ ...exact, run_attempt: 2 }]],
    byAttempt: [[previousMac, ubuntu], [mac]],
  });
  assert.equal(await result, id);
  assert.deepEqual(
    calls.slice(1).map(([endpoint]) => endpoint),
    [
      "repos/fixture/elwood/actions/runs/123/attempts/2/jobs",
      "repos/fixture/elwood/actions/runs/123/attempts/1/jobs",
    ],
  );
});

test("a newer failing platform cannot fall back to an earlier success", async () => {
  const laterMac = { ...mac, conclusion: "failure" };
  const { result } = fixture({
    runs: [[{ ...exact, run_attempt: 2 }]],
    byAttempt: [[mac, ubuntu], [laterMac]],
  });
  await assert.rejects(result, /did not complete coverage on check \(macos-latest\)/u);
});

test("the verifier retries transient GitHub failures at both lookup stages", async () => {
  const { result, waits } = fixture({
    runs: [undefined, [exact], [exact]],
    jobsUnavailable: true,
  });
  assert.equal(await result, id);
  assert.deepEqual(waits, [10_000, 10_000]);
});

for (const [name, options] of [
  ["the CI run", { runs: [null] }],
  ["coverage jobs", { jobs: [null] }],
  ["coverage job steps", { jobs: [{ ...mac, steps: ["success"] }, ubuntu] }],
]) {
  test(`invalid JSON shapes report an explicit error for ${name}`, async () => {
    await assert.rejects(fixture(options).result, {
      message: `GitHub returned an invalid response for ${name}.`,
    });
  });
}
