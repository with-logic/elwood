/** Require the coverage gates for the exact source of a version-bump release (PRD §12). */
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { fetchGitHubApi, RetryableGitHubApiError } from "./release-github-api.mjs";

const ciPath = ".github/workflows/ci.yml";
// The shard and coverage jobs have separate 15- and 5-minute limits.
const timeoutMs = 25 * 60_000;
const pollMs = 10_000;
export const coverageJobNames = ["check (macos-latest)", "check (ubuntu-latest)"];

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function records(value, key, stage) {
  const items = isRecord(value) ? value[key] : undefined;
  if (!(Array.isArray(items) && items.every(isRecord)))
    throw new Error(`GitHub returned an invalid response for ${stage}.`);
  return items;
}

function matchingRun(runs, repository, commit) {
  const matches = runs.filter(
    (run) =>
      run.path === ciPath &&
      run.event === "push" &&
      run.head_branch === "main" &&
      run.head_sha === commit &&
      run.head_repository?.full_name === repository,
  );
  if (matches.length > 1) throw new Error("Multiple CI runs match the release source.");
  return matches[0];
}

function passedCoverage(job, runId, commit) {
  return (
    job.run_id === runId &&
    job.head_sha === commit &&
    job.status === "completed" &&
    job.conclusion === "success" &&
    records(job, "steps", "coverage job steps").some(
      (step) =>
        step.name === "Enforce full coverage" &&
        step.status === "completed" &&
        step.conclusion === "success",
    )
  );
}

async function verifyCoverage(fetch, base, run, commit) {
  const missing = new Set(coverageJobNames);
  for (let attempt = run.run_attempt; attempt > 0; attempt--) {
    const results = await fetch(`${base}/runs/${run.id}/attempts/${attempt}/jobs`, {
      per_page: "100",
    });
    const jobs = records(results, "jobs", "coverage jobs");
    // A selective rerun may omit a platform whose previous job already passed.
    for (const name of missing) {
      const matches = jobs.filter((job) => job.name === name);
      if (matches.length === 0) continue;
      if (matches.length !== 1 || !passedCoverage(matches[0], run.id, commit))
        throw new Error(`Release CI did not complete coverage on ${name}.`);
      missing.delete(name);
    }
    if (missing.size === 0) return;
  }
  throw new Error(`Release CI did not complete coverage on ${[...missing].join(", ")}.`);
}

/**
 * Return the exact main-push run ID after every required coverage job succeeds.
 * Invalid, failed or missing evidence rejects. Tests can supply the remote fetch,
 * monotonic clock and delay without waiting on GitHub or real polling intervals.
 */
export async function waitForReleaseCi(
  repository,
  commit,
  { fetch = fetchGitHubApi, now = () => performance.now(), wait = setTimeout } = {},
) {
  if (!(/^[\w.-]+\/[\w.-]+$/u.test(repository) && /^[a-f0-9]{40}$/u.test(commit)))
    throw new Error("Expected a repository and an exact release commit.");
  const base = `repos/${repository}/actions`;
  const deadline = now() + timeoutMs;
  const fetchBeforeDeadline = (endpoint, fields) => {
    const remaining = deadline - now();
    if (remaining <= 0) throw new RetryableGitHubApiError("coverage evidence", "request timed out");
    return fetch(endpoint, fields, remaining);
  };

  let lastFailure;
  while (now() < deadline) {
    let delay = pollMs;
    try {
      const results = await fetchBeforeDeadline(`${base}/workflows/ci.yml/runs`, {
        event: "push",
        branch: "main",
        head_sha: commit,
      });
      const run = matchingRun(records(results, "workflow_runs", "the CI run"), repository, commit);
      if (run?.status === "completed") {
        if (
          run.conclusion !== "success" ||
          !Number.isSafeInteger(run.id) ||
          run.id <= 0 ||
          !Number.isSafeInteger(run.run_attempt) ||
          run.run_attempt <= 0
        )
          throw new Error("CI did not succeed for the release commit.");
        await verifyCoverage(fetchBeforeDeadline, base, run, commit);
        if (now() < deadline) return run.id;
      }
    } catch (error) {
      if (!(error instanceof RetryableGitHubApiError)) throw error;
      lastFailure = error.message;
      delay = Math.max(delay, error.delayMs);
    }
    await wait(Math.max(0, Math.min(delay, deadline - now())));
  }
  const reason = lastFailure ? ` Last API failure: ${lastFailure}.` : "";
  throw new Error(`Timed out waiting for CI on the release commit.${reason}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const runId = await waitForReleaseCi(process.env.GITHUB_REPOSITORY, process.env.RELEASE_COMMIT);
    process.stdout.write(
      `CI run ${runId} verified full coverage for the release commit on both platforms.\n`,
    );
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
