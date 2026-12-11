/** Reuses one signal-survey scenario and its recorder for the required smoke gate (PRD §12). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The worker calls these assertions inside its Node test.
import assert from "node:assert/strict";
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { notZsh } from "../exporting-zdotdir.ts";
import { pinClaudeBinary } from "../pinned/claude.ts";
import { pinCodexBinary } from "../pinned/codex.ts";
import type { E2eSession } from "../session-events.ts";
import { claudeScenarios } from "../survey/claude-scenarios.ts";
import { surveyClaude } from "../survey/claude-survey.ts";
import { codexScenarios } from "../survey/codex-scenarios.ts";
import { surveyCodex } from "../survey/codex-survey.ts";
import { recordingReport } from "../survey/run.ts";
import type { CanaryCase } from "./cases.ts";
import { verifyDecisions } from "./smoke.ts";

type MarkStage = (stage: RunningStage) => void;

/** Exercise §5.3's public picker after the survey's raw slash command has switched models. */
function withModelSmoke<C extends { readonly session: E2eSession }>(
  scenario: {
    readonly name: string;
    run(context: C): Promise<void>;
  },
  mark: MarkStage,
) {
  return async (context: C) => {
    await scenario.run(context);
    if (scenario.name !== "model-and-effort") return;
    mark("decision smoke");
    const { session } = context;
    await session.waitForStatus((status) => status === "ready", 30_000);
    const models = await session.listModels();
    const target = models.find((row) => row.id && row.id !== "default" && !row.isCurrent);
    assert.ok(target?.id, "picker offered no different model");
    await session.setModel(target.id);
    assert.equal((await session.listModels()).find((row) => row.isCurrent)?.id, target.id);
    mark("survey");
  };
}

export async function runCanaryCase(
  item: CanaryCase,
  binary: string,
  version: string,
  report: MarkStage,
) {
  let stage: RunningStage | undefined;
  const mark: MarkStage = (value) => {
    stage = value;
  };
  const restore = item.agent === "claude" ? pinClaudeBinary(binary) : pinCodexBinary(binary);
  try {
    if (item.agent === "claude" && notZsh) throw new Error(notZsh);
    const record = () => {
      if (item.agent === "claude") {
        const scenario = claudeScenarios.find(({ name }) => name === item.scenario);
        assert.ok(scenario, "unknown Claude survey scenario");
        return surveyClaude(
          version,
          { ...scenario, run: withModelSmoke(scenario, mark) },
          item.mode,
        );
      }
      const scenario = codexScenarios.find(({ name }) => name === item.scenario);
      assert.ok(scenario, "unknown Codex survey scenario");
      return surveyCodex(version, { ...scenario, run: withModelSmoke(scenario, mark) });
    };
    mark("survey");
    const entries = await record();
    const log = item.agent === "claude" ? "transcript" : "rollout";
    assert.deepEqual(recordingReport(entries, item.id, log).problems, []);
    if (item.agent === "codex") {
      assert.equal(entries.find((entry) => entry.source === "log")?.name, "session_meta");
    }
    mark("decision smoke");
    verifyDecisions(item, entries);
  } catch (error) {
    if (stage) report(stage);
    throw error;
  } finally {
    restore();
  }
}
