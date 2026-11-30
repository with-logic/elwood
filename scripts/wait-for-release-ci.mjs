/** Require the coverage gates for the exact source of a version-bump release (PRD §12). */
import { execFileSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const ciPath = ".github/workflows/ci.yml";
const timeoutMs = 15 * 60_000;
const pollMs = 10_000;
const coverageJobs = ["check (macos-latest)", "check (ubuntu-latest)"];

function readGitHub(endpoint, fields) {
  const args = ["api", "--method", "GET", endpoint];
  for (const [key, value] of Object.entries(fields)) args.push("-f", `${key}=${value}`);
  try {
    const response = execFileSync("gh", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    });
    return JSON.parse(response);
  } catch {
    throw new Error("Could not read release CI from GitHub.");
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

function passedCoverage(jobs, name, runId, commit) {
  const matches = jobs.filter((job) => job.name === name);
  return (
    matches.length === 1 &&
    matches.every(
      (job) =>
        job.run_id === runId &&
        job.head_sha === commit &&
        job.status === "completed" &&
        job.conclusion === "success" &&
        job.steps?.some(
          (step) =>
            step.name === "Enforce full coverage" &&
            step.status === "completed" &&
            step.conclusion === "success",
        ),
    )
  );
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
    const { workflow_runs } = await read(`${base}/workflows/ci.yml/runs`, {
      event: "push",
      branch: "main",
      head_sha: commit,
    });
    const run = matchingRun(workflow_runs, repository, commit);
    if (run?.status === "completed") {
      if (run.conclusion !== "success" || !Number.isSafeInteger(run.id) || run.id <= 0)
        throw new Error("CI did not succeed for the release commit.");
      const { jobs } = await read(`${base}/runs/${run.id}/jobs`, {
        filter: "latest",
        per_page: "100",
      });
      for (const name of coverageJobs) {
        if (!passedCoverage(jobs, name, run.id, commit))
          throw new Error(`Release CI did not complete coverage on ${name}.`);
      }
      return run.id;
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
