/**
 * The Claude half of the signal survey (C-E2E-56, PRD §12): each scenario in
 * `survey/claude-scenarios.ts` runs on the Claude on `PATH` with Code Mode off and with it on, and
 * its hooks, transcript records, terminal events and statuses are recorded. Record-only: a scenario passes once it recorded at least one hook, at least one
 * transcript record, and no content (`survey/content-free.ts`). With `ELWOOD_SURVEY_DIR` set, each
 * recording is written there (see `survey/output.ts`).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { skipIf, skipReason, skipTurns } from "./helpers.ts";
import { installedClaudeVersion } from "./pinned/claude.ts";
import { claudeScenarios } from "./survey/claude-scenarios.ts";
import { surveyClaude } from "./survey/claude-survey.ts";
import { contentLeaks } from "./survey/content-free.ts";

const skip = skipIf(skipReason("claude"), skipTurns);
const version =
  (await installedClaudeVersion(skip === false ? undefined : String(skip))) ?? "unknown";

for (const scenario of claudeScenarios) {
  for (const mode of ["off", "on"] as const) {
    test(`C-E2E-56 records what Claude ${version} signals: ${scenario.name}, Code Mode ${mode}`, {
      skip,
      timeout: 360_000,
    }, async (t) => {
      const entries = await surveyClaude(version, scenario, mode);
      const sources = new Set(entries.map((entry) => entry.source));
      assert.ok(sources.has("hook"), `${scenario.name} recorded no hook`);
      assert.ok(sources.has("log"), `${scenario.name} recorded no transcript record`);
      const leaks = contentLeaks(entries);
      assert.equal(leaks.length, 0, `${scenario.name} recorded content at ${leaks.join("; ")}`);
      const timeouts = entries.filter((entry) => entry.name === "timed out").length;
      t.diagnostic(
        `${scenario.name} (${mode}): ${entries.length} entries, ${timeouts} soft timeouts`,
      );
    });
  }
}
