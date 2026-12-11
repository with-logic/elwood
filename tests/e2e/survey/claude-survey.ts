/**
 * Runs one signal-survey scenario on a real Claude (C-E2E-56, PRD §12): a scratch project, one
 * session started (and resumed, if the scenario asks) at the survey's size with a recorder
 * attached, the scenario's steps, then the recording saved (`run.ts`) and the session torn down.
 * Code Mode is set explicitly in the launch shell, after the user's own startup files, so a
 * user's setting cannot change what a scenario records. Every scenario runs with it off and with
 * it on, since Elwood supports Claude either way, and each recording is named for its mode.
 */

import {
  type ClaudeSessionApi,
  resumeClaude,
  type StartClaudeOptions,
  startClaude,
} from "../../../src/index.ts";
import { useExportingZdotdir } from "../exporting-zdotdir.ts";
import { cleanup, type E2eProject, makeProject } from "../helpers.ts";
import { eventSource } from "../session-events.ts";
import { type SurveyTarget, saveBlockedScreens } from "./output.ts";
import { SignalRecording, type SurveyEntry } from "./recorder.ts";
import { recordScenario, redactor, runThenStop, surveySize } from "./run.ts";

// The canary uses the same private home as this native survey. Offline dispatch
// tests replace this module before either the survey or its home is initialized.
export { defaultClaudeConfigDir } from "../claude-home.ts";

export type ClaudeScenarioContext = {
  readonly session: ClaudeSessionApi;
  readonly recording: SignalRecording;
  readonly project: E2eProject;
  /** True requires decision evidence for the canary. Ordinary surveys record the observed signals. */
  readonly canary: boolean;
  /** Stops the session, keeping its record, and resumes it; both are recorded. */
  resume(): Promise<ClaudeSessionApi>;
};

/** Claude Code's experimental Code Mode, set by `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE`. */
export type CodeMode = "off" | "on";

export type ClaudeScenario = {
  readonly name: string;
  /** Start options; the survey owns the folder, state dir, terminal size and Code Mode. */
  readonly start?: Partial<Omit<StartClaudeOptions, "cwd" | "stateDir" | "initialSize" | "env">>;
  /** Prepares the scratch project before launching the native CLI. */
  readonly prepare?: (project: E2eProject) => void;
  /** Observe a newly returned start or resume before its deferred launch warnings fire. */
  readonly onLaunch?: (session: ClaudeSessionApi) => void;
  run(context: ClaudeScenarioContext): Promise<void>;
};

/**
 * Set once a scenario's Claude was not confirmed stopped: it may still use the private Claude home
 * every scenario shares, so later scenarios refuse to run beside it.
 */
let claudeMayStillRun = false;

/** Runs a scenario against the Claude on `PATH` under one Code Mode and returns its entries. */
export async function surveyClaude(
  version: string,
  scenario: ClaudeScenario,
  mode: CodeMode,
  canary = false,
): Promise<readonly SurveyEntry[]> {
  if (claudeMayStillRun)
    throw new Error("An earlier scenario's Claude was not confirmed stopped; refusing to run.");
  const configDir = process.env["CLAUDE_CONFIG_DIR"];
  if (configDir === undefined) throw new Error("claude-home.ts did not set CLAUDE_CONFIG_DIR");
  const project = makeProject("claude");
  const codeModeEnvValue = mode === "on" ? "1" : "0";
  const env = { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: codeModeEnvValue };
  const target: SurveyTarget = {
    agent: "claude",
    version,
    fileStem: `${scenario.name}.code-mode-${mode}`,
  };
  const restoreZdotdir = useExportingZdotdir(
    project.cwd,
    `export CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=${codeModeEnvValue}`,
  );
  const recording = new SignalRecording(redactor(project), [configDir]);
  const options: StartClaudeOptions = {
    cwd: project.cwd,
    stateDir: project.stateDir,
    permissionMode: "bypassPermissions",
    // The cheapest model: the signals do not depend on it, and the survey runs on a shared quota.
    model: "haiku",
    autotrust: true,
    ...scenario.start,
    env,
    initialSize: surveySize,
  };
  let current: ClaudeSessionApi | undefined;
  const track = (session: ClaudeSessionApi) => {
    current = session;
    scenario.onLaunch?.(session);
    recording.attach(eventSource(session), session.statusDecisions());
    saveBlockedScreens(session, target);
    return session;
  };
  const resume = async (from: ClaudeSessionApi) => {
    recording.step("stop");
    await from.stop();
    current = undefined;
    recording.step("resume");
    return track(
      await resumeClaude({
        elwoodSessionId: from.elwoodSessionId,
        cwd: project.cwd,
        stateDir: project.stateDir,
        initialSize: surveySize,
        env,
      }),
    );
  };
  return await runThenStop(
    () =>
      recordScenario(
        recording,
        target,
        () => current,
        async () => {
          scenario.prepare?.(project);
          recording.step("start", { codeMode: mode === "on" });
          const first = track(await startClaude(options));
          await scenario.run({
            get session() {
              return current ?? first;
            },
            recording,
            project,
            canary,
            resume: () => resume(current ?? first),
          });
        },
      ),
    () => cleanup(current).finally(restoreZdotdir),
    () => {
      claudeMayStillRun = true;
    },
  );
}
