/**
 * The Codex half of the signal survey (C-E2E-56, PRD §12): each scenario in
 * `survey/codex-scenarios.ts` runs on the installed standalone Codex and its hooks, rollout
 * records, terminal events and statuses are recorded. Record-only: a scenario passes once its
 * steps could be driven, it recorded at least one hook and at least one rollout record, the
 * rollout was read from its first line (`session_meta`), and it recorded no content
 * (`survey/content-free.ts`). With `ELWOOD_SURVEY_FIXTURES_DIR` set, each recording is written
 * there (see `survey/output.ts`). `ELWOOD_SURVEY_CODEX_VERSION` picks the release.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { codexAuthMissing, skipIf, skipReason, skipTurns } from "./helpers.ts";
import { installedCodexBinary, pinCodexBinary } from "./pinned/codex.ts";
import { codexScenarios } from "./survey/codex-scenarios.ts";
import { surveyCodex } from "./survey/codex-survey.ts";
import { recordingReport } from "./survey/run.ts";

const version = process.env["ELWOOD_SURVEY_CODEX_VERSION"] ?? "0.175.0";
const binary = installedCodexBinary(version);
const skip = skipIf(
  skipReason("codex"),
  skipTurns,
  codexAuthMissing(),
  binary === undefined && `requires the installed standalone Codex ${version}`,
);

for (const scenario of codexScenarios) {
  test(`C-E2E-56 records what Codex ${version} signals: ${scenario.name}`, {
    skip,
    timeout: 360_000,
  }, async (t) => {
    if (binary === undefined) throw new Error(`Codex ${version} is not installed.`);
    t.after(pinCodexBinary(binary));
    const entries = await surveyCodex(version, scenario);
    const report = recordingReport(entries, scenario.name, "rollout");
    t.diagnostic(report.diagnostic);
    assert.deepEqual(report.problems, []);
    const firstLog = entries.find((entry) => entry.source === "log");
    assert.equal(
      firstLog?.name,
      "session_meta",
      `${scenario.name} missed the rollout's first line`,
    );
  });
}
