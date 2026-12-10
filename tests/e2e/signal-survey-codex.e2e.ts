/**
 * The Codex half of the signal survey (C-E2E-56, PRD §12): each scenario in
 * `survey/codex-scenarios.ts` runs on the installed standalone Codex and its hooks, rollout
 * records, terminal events and statuses are recorded. Record-only: a scenario passes once it
 * recorded at least one hook, at least one rollout record, and no content
 * (`survey/content-free.ts`). With `ELWOOD_SURVEY_DIR` set, each recording is written there (see
 * `survey/output.ts`). `ELWOOD_SURVEY_CODEX` picks the release.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { codexAuthMissing, skipIf, skipReason, skipTurns } from "./helpers.ts";
import { installedCodexBinary, pinCodexBinary } from "./pinned/codex.ts";
import { codexScenarios } from "./survey/codex-scenarios.ts";
import { surveyCodex } from "./survey/codex-survey.ts";
import { contentLeaks } from "./survey/content-free.ts";

const version = process.env["ELWOOD_SURVEY_CODEX"] ?? "0.175.0";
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
    const sources = new Set(entries.map((entry) => entry.source));
    assert.ok(sources.has("hook"), `${scenario.name} recorded no hook`);
    assert.ok(sources.has("log"), `${scenario.name} recorded no rollout record`);
    const leaks = contentLeaks(entries);
    assert.equal(leaks.length, 0, `${scenario.name} recorded content at ${leaks.join("; ")}`);
    const timeouts = entries.filter((entry) => entry.name === "timed out").length;
    t.diagnostic(`${scenario.name}: ${entries.length} entries, ${timeouts} soft timeouts`);
  });
}
