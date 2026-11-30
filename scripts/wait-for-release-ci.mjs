/** Require the coverage gates for the exact source of a version-bump release (PRD §12). */
import { execFileSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const ciPath = ".github/workflows/ci.yml";
// The shard and coverage jobs have separate 15- and 5-minute limits.
const timeoutMs = 25 * 60_000;
const pollMs = 10_000;
const coverageJobs = ["check (macos-latest)", "check (ubuntu-latest)"];

function readGitHub(endpoint, fields) {
  const args = ["api", "--method", "GET", endpoint];
  for (const [key, value] of Object.entries(fields)) args.push("-f", `${key}=${value}`);
  const stage = endpoint.endsWith("/jobs") ? "coverage jobs" : "the CI run";
  let response;
  try {
    response = execFileSync("gh", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    });
  } catch (error) {
    if (error.code === "ETIMEDOUT" || /\(HTTP (?:429|5\d\d)\)\s*$/mu.test(error.stderr ?? ""))
      return undefined;
    throw new Error(`GitHub CLI could not read ${stage}.`);
  }
  try {
    return JSON.parse(response);
  } catch {
    throw new Error(`GitHub returned invalid JSON for ${stage}.`);
  }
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
    job.steps?.some(
      (step) =>
        step.name === "Enforce full coverage" &&
        step.status === "completed" &&
        step.conclusion === "success",
    )
  );
}

async function verifyCoverage(read, base, run, commit) {
  const missing = new Set(coverageJobs);
  for (let attempt = run.run_attempt; attempt > 0; attempt--) {
    const results = await read(`${base}/runs/${run.id}/attempts/${attempt}/jobs`, {
      per_page: "100",
    });
    if (results === undefined) return false;
    // A selective rerun may omit a platform whose previous job already passed.
    for (const name of missing) {
      const matches = results.jobs.filter((job) => job.name === name);
      if (matches.length === 0) continue;
      if (matches.length !== 1 || !passedCoverage(matches[0], run.id, commit))
        throw new Error(`Release CI did not complete coverage on ${name}.`);
      missing.delete(name);
    }
    if (missing.size === 0) return true;
  }
  throw new Error(`Release CI did not complete coverage on ${[...missing].join(", ")}.`);
}

export async function waitForReleaseCi(
  repository,
  commit,
  { read = readGitHub, now = () => performance.now(), wait = setTimeout } = {},
) {
  if (!(/^[\w.-]+\/[\w.-]+$/u.test(repository) && /^[a-f0-9]{40}$/u.test(commit)))
    throw new Error("Expected a repository and an exact release commit.");
  const base = `repos/${repository}/actions`;
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    const results = await read(`${base}/workflows/ci.yml/runs`, {
      event: "push",
      branch: "main",
      head_sha: commit,
    });
    const run = results && matchingRun(results.workflow_runs, repository, commit);
    if (run?.status === "completed") {
      if (
        run.conclusion !== "success" ||
        !Number.isSafeInteger(run.id) ||
        run.id <= 0 ||
        !Number.isSafeInteger(run.run_attempt) ||
        run.run_attempt <= 0
      )
        throw new Error("CI did not succeed for the release commit.");
      if (await verifyCoverage(read, base, run, commit)) return run.id;
    }
    await wait(Math.max(0, Math.min(pollMs, deadline - now())));
  }
  throw new Error("Timed out waiting for CI on the release commit.");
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
