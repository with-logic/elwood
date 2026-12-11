/** Keep the required platform checks dependent on all Vitest tests and reports. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const coverageStep = /- name: Enforce full coverage\n {8}run: \|\n((?: {10}[^\n]*\n)+)/u.exec(
  workflow,
)?.[1];
const shardCount = Number(/^ {2}TEST_SHARD_COUNT: (\d+)$/mu.exec(workflow)?.[1]);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const coverageMetrics = ["statements", "branches", "functions", "lines"];

test("a newer main push cannot replace another commit's pending CI", () => {
  assert.match(
    workflow,
    /^ {2}group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.event_name == 'push' && github\.sha \|\| github\.ref \}\}$/mu,
  );
  assert.match(
    workflow,
    /^ {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/mu,
  );
});

test("the coverage gate requires shard reports and completed aggregate results", (t) => {
  assert.ok(coverageStep);
  assert.ok(shardCount > 1);
  const scratch = mkdtempSync(join(tmpdir(), "elwood-ci-coverage-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const artifacts = join(scratch, "vitest");
  const reports = join(artifacts, "reports");
  mkdirSync(reports, { recursive: true });
  for (let shard = 1; shard < shardCount; shard += 1) {
    writeFileSync(join(reports, `shard-${shard}.json`), "report");
    writeFileSync(join(artifacts, `root-${shard}`), "/shard root\n");
  }
  const run = () =>
    spawnSync("bash", ["-e", "-c", `npm() { printf '%s\\n' "$@"; }\n${coverageStep}`], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, RUNNER_TEMP: scratch, TEST_SHARD_COUNT: String(shardCount) },
    });
  const last = join(reports, `shard-${shardCount}.json`);
  for (const report of [undefined, ""]) {
    if (report !== undefined) writeFileSync(last, report);
    const result = run();
    assert.equal(result.status, 1);
    assert.equal(result.stdout.trim(), `::error::Missing Vitest results for shard ${shardCount}.`);
  }
  writeFileSync(last, "report");
  const lastRoot = join(artifacts, `root-${shardCount}`);
  for (const root of [undefined, "", "relative", "/different"]) {
    if (root !== undefined) writeFileSync(lastRoot, root);
    const invalid = run();
    assert.equal(invalid.status, 1);
    assert.match(invalid.stdout, /Missing or inconsistent Vitest workspace/u);
  }
  writeFileSync(lastRoot, "/shard root\n");
  const incomplete = run();
  assert.equal(incomplete.status, 1);
  assert.match(incomplete.stderr, /ENOENT:.*tests\.json/u);

  const results = join(scratch, "vitest-results");
  const coverage = join(results, "coverage");
  mkdirSync(coverage, { recursive: true });
  writeFileSync(
    join(results, "tests.json"),
    JSON.stringify({
      success: true,
      numPassedTests: 1,
      numTotalTests: 1,
      numFailedTests: 0,
      testResults: [{}],
    }),
  );
  const writeCoverage = (covered) => {
    const total = Object.fromEntries(
      coverageMetrics.map((metric) => [metric, { total: 1, covered }]),
    );
    writeFileSync(join(coverage, "coverage-summary.json"), JSON.stringify({ total }));
  };
  writeCoverage(0);
  assert.match(run().stderr, /The merged Vitest report must cover every statements item/u);
  writeCoverage(1);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "test",
    "--",
    `--config=${join(repo, "vitest.config.ts")}`,
    "--root=/shard root",
    `--merge-reports=${reports}`,
    "--silent",
    "--reporter=json",
    `--outputFile=${join(results, "tests.json")}`,
    `--coverage.reportsDirectory=${coverage}`,
    "--coverage.reporter=json-summary",
    "1 tests passed (1 total) across 1 files.",
    ...coverageMetrics.map((metric) => `${metric}: 100% (1/1)`),
  ]);
});

test("Vitest enforces all four 100% coverage thresholds across reports", (t) => {
  const root = mkdtempSync(join(tmpdir(), "elwood-ci-vitest-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reports = join(root, "reports");
  const results = join(root, "vitest-results");
  symlinkSync(join(repo, "node_modules"), join(root, "node_modules"), "dir");
  mkdirSync(join(root, "tests", "helpers"), { recursive: true });
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "tests", "helpers", "preload.ts"), "export {};");
  writeFileSync(
    join(root, "src", "ready.ts"),
    `function waiting() {
      return 0;
    }
    export const ready = (yes: boolean) => yes ? 1 : waiting();`,
  );

  const writeTest = (name, value) =>
    writeFileSync(
      join(root, "tests", `${name}.test.ts`),
      `import { expect, test } from "vitest";
       import { ready } from "../src/ready";
       test(${JSON.stringify(name)}, () => expect(ready(${value})).toBe(${Number(value)}));`,
    );
  const runVitest = (cwd, ...args) => {
    const result = spawnSync(
      process.execPath,
      [
        join(repo, "node_modules/vitest/vitest.mjs"),
        "run",
        "--coverage",
        "--environment=node",
        `--config=${join(repo, "vitest.config.ts")}`,
        ...args,
      ],
      { cwd, encoding: "utf8", timeout: 15_000 },
    );
    if (result.error) throw result.error;
    return {
      status: result.status,
      output: stripVTControlCharacters(`${result.stdout}\n${result.stderr}`),
    };
  };
  const runShard = (index) => {
    const result = runVitest(
      root,
      "--mode=ci-shard",
      `--shard=${index}/2`,
      "--reporter=blob",
      `--outputFile.blob=${join(reports, `shard-${index}.json`)}`,
    );
    assert.equal(result.status, 0, result.output);
  };
  const merge = () =>
    runVitest(
      repo,
      `--root=${root}`,
      `--merge-reports=${reports}`,
      "--silent",
      "--reporter=json",
      `--outputFile=${join(results, "tests.json")}`,
      `--coverage.reportsDirectory=${join(results, "coverage")}`,
      "--coverage.reporter=json-summary",
    );

  writeTest("ready", true);
  writeTest("waiting", false);
  runShard(1);
  runShard(2);
  const complete = merge();
  assert.equal(complete.status, 0, complete.output);
  const verified = spawnSync(
    process.execPath,
    [join(repo, "scripts", "verify-ci-coverage.mjs"), results],
    { encoding: "utf8" },
  );
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /2 tests passed \(2 total\) across 2 files/u);

  writeTest("waiting", true);
  runShard(1);
  runShard(2);
  const uncovered = merge();
  assert.equal(uncovered.status, 1, uncovered.output);
  for (const metric of coverageMetrics) {
    assert.match(
      uncovered.output,
      new RegExp(`Coverage for ${metric} \\([\\d.]+%\\).*global threshold \\(100%\\)`, "u"),
    );
  }
});
