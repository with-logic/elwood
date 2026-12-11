/** Reuses one signal-survey scenario and its recorder for the required smoke gate (PRD §12). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The worker calls these assertions inside its Node test.
import assert from "node:assert/strict";
import { CanaryCheckFailure, type RunningStage } from "../../../scripts/canary/stages.ts";
import { claudeHooksDisclosureVersion } from "../../../src/claude/preflight.ts";
import { compareVersions } from "../../../src/core/versions.ts";
import { notZsh } from "../exporting-zdotdir.ts";
import { pinClaudeBinary } from "../pinned/claude.ts";
import { pinCodexBinary } from "../pinned/codex.ts";
import { claudeScenarios, claudeTrustState } from "../survey/claude-scenarios.ts";
import { defaultClaudeConfigDir, surveyClaude } from "../survey/claude-survey.ts";
import {
  codexScenarios,
  codexTrustState,
  prepareUntrustedCodex,
} from "../survey/codex-scenarios.ts";
import { surveyCodex } from "../survey/codex-survey.ts";
import { recordingReport } from "../survey/run.ts";
import type { CanaryCase } from "./cases.ts";
import { withAutoModeResume } from "./claude-auto-mode.ts";
import { verifyClaudeModelAndCompaction } from "./claude-model.ts";
import { checkClaudePrivateOutput } from "./claude-private-output.ts";
import { verifyClaudeRenderer } from "./claude-renderer.ts";
import { verifyClaudeWorkspaceTrust } from "./claude-workspace.ts";
import { verifyCodexDaemonCleanup } from "./codex-daemon.ts";
import { verifyCodexHighTrustStartup } from "./codex-high-trust.ts";
import { verifyCodexModelAndCompaction } from "./codex-model.ts";
import { verifySignedOutCodexKeyPage } from "./codex-sign-in.ts";
import { withConfiguredStartup } from "./codex-startup.ts";
import { withNativeUpdateOffer } from "./codex-update.ts";
import { withClaudeFidelity, withCodexFidelity } from "./config-fidelity.ts";
import { checkFolderBack } from "./folder-back.ts";
import { checkIdleComposer } from "./idle-composer.ts";
import { withLiveSmoke } from "./live-smoke.ts";
import { verifyClaudePersonaResume, withCodexPersona } from "./long-persona.ts";
import { surveyNativeCodexStartup } from "./native-codex-startup.ts";
import { verifyDecisions, verifyDefaultTurn } from "./smoke.ts";

import { resumeVersionWarnings } from "./version-warnings.ts";

type MarkStage = (stage: RunningStage) => void;

/**
 * Pin probes and PTYs to the supplied CLI binary for one versioned survey. Report the
 * active survey or decision stage on failure, rethrow, and restore the pin on exit.
 */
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
  const restore = { claude: pinClaudeBinary, codex: pinCodexBinary }[item.agent](binary);
  const isClaudePlainTurnOffCase = item.id === "claude/plain-turn/off";
  const configuredStartup = item.id === "codex/plain-turn";
  const versions =
    item.scenario === "resume" ? resumeVersionWarnings(item.agent, version) : undefined;
  try {
    const checksCodexStartupTrust = item.id === "codex/startup-trust";
    if ((item.agent === "claude" || checksCodexStartupTrust) && notZsh)
      throw new CanaryCheckFailure("survey: requires zsh login shell");
    if (checksCodexStartupTrust) {
      mark("decision smoke: signed-out API key page");
      await verifySignedOutCodexKeyPage();
      mark("decision smoke: Codex high-trust startup");
      await verifyCodexHighTrustStartup(mark);
      // The managed daemon first became a stable Codex feature in 0.158.
      if (compareVersions(version, "0.158.0") >= 0) {
        mark("decision smoke: Codex private daemon cleanup");
        await verifyCodexDaemonCleanup(binary);
      }
    }
    if (item.id === "codex/model-and-effort") {
      mark("decision smoke: Codex profile default");
      const { verifyCodexProfileDefault } = await import("./codex-profile-default.ts");
      await verifyCodexProfileDefault();
    }
    const record = () => {
      switch (item.agent) {
        case "claude": {
          const scenario = claudeScenarios.find(({ name }) => name === item.scenario);
          assert.ok(scenario, "unknown Claude survey scenario");
          const selected =
            scenario.name === "resume"
              ? withAutoModeResume(scenario, defaultClaudeConfigDir, mark)
              : scenario;
          const run = withLiveSmoke(
            item.agent,
            selected,
            mark,
            ({ project }) => claudeTrustState(project.cwd).trustAccepted,
            ({ session }) => checkIdleComposer(item.agent, session, mark),
            verifyClaudeModelAndCompaction,
          );
          const setup: typeof scenario = {
            ...selected,
            ...(versions && { onLaunch: versions.observe }),
            run: isClaudePlainTurnOffCase
              ? (context) => checkClaudePrivateOutput(context, run, mark)
              : run,
          };
          return surveyClaude(
            version,
            setup.name === "plain-turn" ? withClaudeFidelity(setup, mark) : setup,
            item.mode,
            true,
          );
        }
        case "codex": {
          const scenario = codexScenarios.find(({ name }) => name === item.scenario);
          assert.ok(scenario, "unknown Codex survey scenario");
          const run = (setup: typeof scenario) => {
            const survey = setup.name === "startup-trust" ? surveyNativeCodexStartup : surveyCodex;
            return survey(
              version,
              {
                ...setup,
                ...(versions && { onLaunch: versions.observe }),
                run: withLiveSmoke(
                  "codex",
                  setup,
                  mark,
                  ({ project, sandbox }) =>
                    codexTrustState(sandbox.home, project.cwd).trustLevel === "trusted",
                  ({ session }) => checkIdleComposer(item.agent, session, mark),
                  verifyCodexModelAndCompaction,
                ),
              },
              {
                binary,
                ...(setup.name === "startup-trust" && { beforeRecording: checkFolderBack }),
              },
            );
          };
          if (item.id === "codex/resume") return run(withCodexPersona(scenario));
          if (item.id === "codex/idle-escape") return withNativeUpdateOffer(scenario, mark, run);
          return configuredStartup
            ? withConfiguredStartup(
                withCodexFidelity({ ...scenario, prepare: prepareUntrustedCodex }, mark),
                mark,
                run,
              )
            : run(scenario);
        }
        default:
          throw new Error(`Unsupported canary adapter: ${item satisfies never}`);
      }
    };
    mark("survey");
    const entries = await record();
    const log = item.agent === "claude" ? "transcript" : "rollout";
    const { firstProblem } = recordingReport(entries, item.id, log);
    if (firstProblem) throw new CanaryCheckFailure(`survey: ${firstProblem}`);
    if (
      item.agent === "codex" &&
      entries.find((entry) => entry.source === "log")?.name !== "session_meta"
    ) {
      throw new CanaryCheckFailure("survey: missing initial session_meta");
    }
    mark("decision smoke");
    versions?.verify();
    if (configuredStartup) verifyDefaultTurn(entries);
    verifyDecisions(item, entries);
    if (isClaudePlainTurnOffCase) {
      mark("decision smoke: Claude fullscreen recovery");
      await verifyClaudeRenderer(binary, "off");
    }
    if (item.agent === "claude" && item.scenario === "permission") {
      await verifyClaudePersonaResume(item.mode);
    }
    if (
      item.id === "claude/startup-trust/off" &&
      compareVersions(version, claudeHooksDisclosureVersion) >= 0
    ) {
      await verifyClaudeWorkspaceTrust(mark);
    }
  } catch (error) {
    if (error instanceof CanaryCheckFailure) report(error.reason);
    else if (stage) report(stage);
    throw error;
  } finally {
    versions?.restore();
    restore();
  }
}
