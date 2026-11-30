/** A version-bump release consumes successful coverage of its own GitHub Actions source. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { waitForReleaseCi } from "../../scripts/wait-for-release-ci.mjs";
import { runStep } from "./release-fixture.mjs";

const repository = "fixture/elwood";
const sha = "a".repeat(40);
const otherSha = "b".repeat(40);
const id = 123;
const ok = { status: "completed", conclusion: "success" };
const exact = {
  id,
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

function fixture({ runs = [[exact]], jobs = [mac, ubuntu] } = {}) {
  let time = 0;
  const calls = [];
  const waits = [];
  const result = waitForReleaseCi(repository, sha, {
    read(endpoint, fields) {
      calls.push([endpoint, fields]);
      if (endpoint.endsWith("ci.yml/runs")) return { workflow_runs: runs.shift() ?? [] };
      return { jobs };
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
  for (const call of calls.slice(0, 3)) {
    assert.deepEqual(call, [
      "repos/fixture/elwood/actions/workflows/ci.yml/runs",
      { event: "push", branch: "main", head_sha: sha },
    ]);
  }
  assert.deepEqual(calls[3], [
    "repos/fixture/elwood/actions/runs/123/jobs",
    { filter: "latest", per_page: "100" },
  ]);
});

test("times out with no exact source run", async () => {
  const { result, waits } = fixture({ runs: [] });
  await assert.rejects(result, /Timed out waiting for CI/u);
  assert.equal(
    waits.reduce((elapsed, delay) => elapsed + delay, 0),
    15 * 60_000,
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
    "with a skipped coverage step",
    [mac, { ...ubuntu, steps: [{ ...ubuntu.steps[0], conclusion: "skipped" }] }],
  ],
]) {
  test(`blocks release when a coverage job is ${name}`, async () => {
    await assert.rejects(fixture({ jobs }).result, /Release CI did not complete coverage/u);
  });
}

test("the release job stops before building if the CI verification fails", () => {
  const run = runStep("name: Verify the release commit's CI and build", {
    cwd: process.cwd(),
    expressions: { "github.token": "fixture", "needs.secret-scan.outputs.commit": sha },
    prelude: [
      'node() { [ "$*" = "scripts/wait-for-release-ci.mjs" ] && return 37; }',
      'npm() { echo "unexpected build"; }',
    ].join("\n"),
  });
  assert.equal(run.status, 37, run.stderr);
  assert.equal(run.stdout, "");
});
