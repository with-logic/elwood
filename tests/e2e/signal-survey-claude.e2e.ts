/**
 * The Claude half of the signal survey (C-E2E-56, PRD §12): each scenario in
 * `survey/claude-scenarios.ts` runs on the Claude on `PATH` with Code Mode off and with it on, and
 * its hooks, transcript records, terminal events and statuses are recorded. Record-only: a
 * scenario passes once its steps could be driven and it recorded at least one hook, at least one
 * transcript record, and no content (`survey/content-free.ts`). Code Mode is set through zsh
 * startup files, so the survey needs zsh as the login shell. With `ELWOOD_SURVEY_FIXTURES_DIR`
 * set, each recording is written there (see `survey/output.ts`). `ELWOOD_SURVEY_CLAUDE_VERSION`
 * pins an installed native release instead of the Claude on `PATH`; a pinned Claude runs with
 * its updater off (`pinned/claude.ts`).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { notZsh } from "./exporting-zdotdir.ts";
import { skipIf, skipReason, skipTurns } from "./helpers.ts";
import { claudeInstalled, installedClaudeVersion, pinInstalledClaude } from "./pinned/claude.ts";
import { claudeScenarios } from "./survey/claude-scenarios.ts";
import { surveyClaude } from "./survey/claude-survey.ts";
import { recordingReport } from "./survey/run.ts";

const pinned = process.env["ELWOOD_SURVEY_CLAUDE_VERSION"];
const unavailable = skipIf(
  skipReason("claude"),
  skipTurns,
  notZsh,
  pinned !== undefined && !claudeInstalled(pinned) && `requires the installed Claude ${pinned}`,
);
const version =
  pinned ?? (await installedClaudeVersion(unavailable === false ? undefined : unavailable));
const skip =
  unavailable || (version === null && "the installed Claude's version could not be read");

for (const scenario of claudeScenarios) {
  for (const mode of ["off", "on"] as const) {
    test(`C-E2E-56 records what Claude ${version} signals: ${scenario.name}, Code Mode ${mode}`, {
      skip,
      timeout: 360_000,
    }, async (t) => {
      if (version === null) throw new Error("The installed Claude's version could not be read.");
      if (pinned !== undefined) t.after(pinInstalledClaude(pinned));
      const entries = await surveyClaude(version, scenario, mode);
      const report = recordingReport(entries, `${scenario.name}, Code Mode ${mode}`, "transcript");
      t.diagnostic(report.diagnostic);
      assert.deepEqual(report.problems, []);
    });
  }
}
