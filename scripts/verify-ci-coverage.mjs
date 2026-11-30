/** Verify that the shard merge completed with full coverage (PRD §12). */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const directory = process.argv[2];
const tests = JSON.parse(readFileSync(join(directory, "tests.json"), "utf8"));
const { total } = JSON.parse(
  readFileSync(join(directory, "coverage", "coverage-summary.json"), "utf8"),
);

if (
  tests.success !== true ||
  !Number.isSafeInteger(tests.numPassedTests) ||
  tests.numPassedTests < 1 ||
  !Number.isSafeInteger(tests.numTotalTests) ||
  tests.numTotalTests < tests.numPassedTests ||
  tests.numFailedTests !== 0 ||
  !Array.isArray(tests.testResults) ||
  tests.testResults.length === 0
) {
  throw new Error("The merged Vitest report has no successful test run.");
}

const coverageLines = ["statements", "branches", "functions", "lines"].map((metric) => {
  const counts = total?.[metric];
  if (!Number.isSafeInteger(counts?.total) || counts.total < 1 || counts.covered !== counts.total) {
    throw new Error(`The merged Vitest report must cover every ${metric} item.`);
  }
  return `${metric}: 100% (${counts.covered}/${counts.total})`;
});
process.stdout.write(
  `${tests.numPassedTests} tests passed (${tests.numTotalTests} total) across ${tests.testResults.length} files.\n${coverageLines.join("\n")}\n`,
);
