/** Keep GitHub release creation retryable after npm publication succeeds. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { job, runStep } from "./release-fixture.mjs";

const scratch = mkdtempSync(join(tmpdir(), "elwood-release-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

test("GitHub release creation retries independently of npm publication", () => {
  const publish = job("publish");
  const githubRelease = job("github-release");

  assert.match(publish, /^ +npm publish --access public$/mu);
  assert.doesNotMatch(publish, /action-gh-release/);
  assert.match(githubRelease, /needs: \[resolve, publish\]/);
  assert.match(githubRelease, /uses: softprops\/action-gh-release/);
  assert.match(githubRelease, /tag_name:.*needs\.resolve\.outputs\.tag/);
  assert.doesNotMatch(githubRelease, /npm publish/);
});

// GitHub orders `legacy` releases by commit date, so re-running an older
// release's job leaves the newest release Latest.
test("the GitHub release leaves Latest to GitHub's commit-date order", () => {
  assert.match(
    job("github-release"),
    /uses: softprops\/action-gh-release@v2\n {8}with:\n(?: {10}\S.*\n)*? {10}make_latest: legacy\n/u,
  );
});

const workflow = readFileSync(
  new URL("../../.github/workflows/release.yml", import.meta.url),
  "utf8",
);

// The re-run notes sit directly above `on:`; an edit to them must keep every release path.
test("the release workflow keeps its push, tag and manual triggers", () => {
  assert.match(
    workflow,
    /^on:\n {2}push:\n {4}branches: \[main\]\n {4}tags: \["v\*\.\*\.\*"\]\n {2}workflow_dispatch:\n/mu,
  );
});

// npm moves `latest` to whatever version an upload names, after checks that
// read the registry first, so overlapping publish jobs could leave it on the
// older version; GitHub's default queue would cancel a waiting release. Only
// the publish job queues, so a run that releases nothing never waits.
test("publish jobs take turns, keeping every waiting job", () => {
  assert.match(
    job("publish"),
    /^ {4}concurrency:\n {6}group: release-\$\{\{ github\.repository \}\}\n {6}cancel-in-progress: false\n {6}queue: max\n/mu,
  );
  assert.doesNotMatch(workflow, /^concurrency:/mu);
});

// The lookup decides before the build: a re-run with nothing left to publish
// skips the install, check and tarball smoke, and a version that cannot be
// published fails before its tag is pushed.
const publishSteps = job("publish")
  .split(/^ {6}- /mu)
  .slice(1);
const publishStepNames = publishSteps.map((step) => /^(?:name|uses): (.+)$/mu.exec(step)?.[1]);
const publishStep = (name) => publishSteps[publishStepNames.indexOf(name)];

test("the npm lookup runs before the build and the tag push", () => {
  assert.deepEqual(publishStepNames, [
    "actions/checkout@v6",
    "actions/setup-node@v6",
    "Verify package version matches the release tag",
    "Look up this version on npm",
    "Verify the release commit contains its assembled changelog",
    "Require CI coverage for the release commit",
    "Install dependencies",
    "Build the verified release commit",
    "Build, typecheck, lint, line cap, unit and conformance tests",
    "Verify the packed tarball carries a runnable CLI",
    "Create tag",
    "Publish to npm",
  ]);
  assert.match(publishStep("Look up this version on npm"), /^ {8}id: npm_lookup$/mu);
  assert.match(
    publishStep("Verify the release commit contains its assembled changelog"),
    /^ {8}run: node scripts\/release-changelog\.mjs --check$/mu,
  );
});

for (const name of [
  "Verify the release commit contains its assembled changelog",
  "Install dependencies",
  "Verify the packed tarball carries a runnable CLI",
  "Publish to npm",
]) {
  test(`${name} runs only when the lookup finds something to publish`, () => {
    assert.match(
      publishStep(name),
      /^ {8}if: steps\.npm_lookup\.outputs\.should_publish == 'true'$/mu,
    );
  });
}

test("reuses coverage only for a main push and runs the local gate for other releases", () => {
  const main = publishStep("Require CI coverage for the release commit");
  assert.match(main, /RELEASE_COMMIT: \$\{\{ needs\.secret-scan\.outputs\.commit \}\}/u);
  assert.match(main, /COVERED_COMMIT: \$\{\{ needs\.verify-ci\.outputs\.commit \}\}/u);
  const build = publishStep("Build the verified release commit");
  const condition =
    /^ {8}if: steps\.npm_lookup\.outputs\.should_publish == 'true' && github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'$/mu;
  assert.match(main, condition);
  assert.match(build, condition);
  assert.match(build, /^ {8}run: npm run build$/mu);

  const direct = publishStep("Build, typecheck, lint, line cap, unit and conformance tests");
  assert.match(
    direct,
    /^ {8}if: steps\.npm_lookup\.outputs\.should_publish == 'true' && \(github\.event_name != 'push' \|\| github\.ref != 'refs\/heads\/main'\)$/mu,
  );
  assert.match(direct, /^ {8}run: npm run check$/mu);
});

// A re-run with nothing left to publish still reuses the tag, so "Create tag"
// carries no lookup gate: only the tag-push exclusion, with the implicit
// `success()` that skips it after a failed lookup or build.
test("Create tag runs after every successful lookup, except on a tag push", () => {
  assert.match(
    publishStep("Create tag"),
    /^ {8}if: \$\{\{ !startsWith\(github\.ref, 'refs\/tags\/'\) \}\}$/mu,
  );
});

// On a miss, setup-node saves its cache folder as it is, so a re-run that
// skips `npm ci` would store a near-empty cache under the lockfile's key.
test("the publish job keeps no npm cache", () => {
  assert.doesNotMatch(publishStep("actions/setup-node@v6"), /^ {10}cache:/mu);
});

// Replays real `gh api` answers for the exact lookup the step makes; any
// other call fails. GitHub answers 404 for a draft as for a missing release.
const releaseLookup = [
  "gh() {",
  '  [ "$GH_TOKEN" = fixture-token ] || return 2',
  '  [ "$*" = "api repos/$GITHUB_REPOSITORY/releases/tags/v1.2.3 --jq .html_url" ] || return 2',
  '  case "$FIXTURE_STATUS" in',
  '    200) echo "https://github.com/$GITHUB_REPOSITORY/releases/tag/v1.2.3" ;;',
  '    404) echo \'{"message":"Not Found","status":"404"}\'',
  '      echo "gh: Not Found (HTTP 404)" >&2; return 1 ;;',
  '    401) echo \'{"message":"Bad credentials","status":"401"}\'',
  '      echo "gh: Bad credentials (HTTP 401)" >&2; return 1 ;;',
  '    *) echo "error connecting to api.github.com" >&2; return 1 ;;',
  "  esac",
  "}",
].join("\n");

function checkRelease(status) {
  // GitHub creates the output file before the step runs.
  const output = join(scratch, `release-lookup-${status}`);
  writeFileSync(output, "");
  const result = runStep("name: Check for a published GitHub release", {
    cwd: scratch,
    env: {
      FIXTURE_STATUS: status,
      GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: "fixture/elwood",
      RUNNER_TEMP: scratch,
    },
    expressions: { "github.token": "fixture-token", "needs.resolve.outputs.tag": "v1.2.3" },
    prelude: releaseLookup,
  });
  return { output: readFileSync(output, "utf8"), result };
}

test("a re-run leaves an already published GitHub release unchanged", () => {
  const { output, result } = checkRelease("200");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(output, "published=true\n");
  assert.match(
    job("github-release"),
    /- name: Check for a published GitHub release\n {8}id: existing\n[\s\S]*?- name: Create GitHub release\n {8}if: steps\.existing\.outputs\.published != 'true'\n/u,
  );
});

test("a draft or missing GitHub release goes to the release action", () => {
  const { output, result } = checkRelease("404");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(output, "");
});

for (const [label, status, reason] of [
  ["a failed GitHub release lookup", "401", "HTTP 401"],
  ["a GitHub release lookup that never reaches GitHub", "offline", "no HTTP status"],
]) {
  test(`${label} fails the job, logging only its status`, () => {
    const { output, result } = checkRelease(status);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, `::error::could not look up GitHub release v1.2.3: ${reason}\n`);
    assert.equal(output, "");
  });
}
