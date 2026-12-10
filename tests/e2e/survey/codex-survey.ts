/**
 * Runs one signal-survey scenario on a real Codex (C-E2E-56, PRD §12): a private Codex home with
 * the scenario's config, one session started (and resumed, if the scenario asks) with a recorder
 * attached, the scenario's steps, then the recording written and the scratch removed the way every
 * real-Codex test ends.
 */

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import {
  type CodexSessionApi,
  resumeCodex,
  type StartCodexOptions,
  startCodex,
} from "../../../src/index.ts";
import { smallModelCodexConfig } from "../codex-small-model-config.ts";
import { codexLaunches, runCodexTest } from "../codex-test-end.ts";
import type { CodexSandbox, E2eProject } from "../helpers.ts";
import { makeProject } from "../helpers.ts";
import { sandboxedCodexHome } from "../scratch.ts";
import {
  type SurveyTarget,
  saveBlockedScreens,
  saveScreen,
  writeRawSurvey,
  writeSurvey,
} from "./output.ts";
import { SignalRecording, type SurveyEntry } from "./recorder.ts";

export type CodexScenarioContext = {
  readonly session: CodexSessionApi;
  readonly recording: SignalRecording;
  readonly project: E2eProject;
  readonly sandbox: CodexSandbox;
  /** Tears the session down and resumes it, recording both. */
  resume(): Promise<CodexSessionApi>;
};

export type CodexScenario = {
  readonly name: string;
  readonly config?: string;
  readonly start?: Partial<Omit<StartCodexOptions, "cwd" | "stateDir">>;
  /** Runs before the launch, for a scenario that shapes the project or reads state files. */
  readonly prepare?: (project: E2eProject, sandbox: CodexSandbox) => void;
  run(context: CodexScenarioContext): Promise<void>;
};

/** Replaces the scratch paths a title may carry with placeholders. */
function redactor(project: E2eProject, sandbox: CodexSandbox): (text: string) => string {
  const pairs: [string, string][] = [
    [realpathSync(project.cwd), "<project>"],
    [project.cwd, "<project>"],
    [sandbox.home, "<codex-home>"],
    [homedir(), "<home>"],
    [basename(project.cwd), "<project>"],
  ];
  return (text) => pairs.reduce((out, [path, mark]) => out.split(path).join(mark), text);
}

/** Runs a scenario against the Codex on `PATH` (pinned by the caller) and returns its entries. */
export async function surveyCodex(
  version: string,
  scenario: CodexScenario,
): Promise<readonly SurveyEntry[]> {
  const project = makeProject("codex");
  const target: SurveyTarget = { agent: "codex", version, scenario: scenario.name };
  const sandbox = sandboxedCodexHome(project, scenario.config ?? smallModelCodexConfig);
  const launches = codexLaunches();
  const sessions: CodexSessionApi[] = [];
  const recording = new SignalRecording(redactor(project, sandbox));
  let entries: readonly SurveyEntry[] = [];
  await runCodexTest({ sessions: () => sessions, sandbox, launches }, async () => {
    scenario.prepare?.(project, sandbox);
    const options: StartCodexOptions = {
      cwd: project.cwd,
      stateDir: project.stateDir,
      sandbox: "read-only",
      approvalPolicy: "never",
      autotrust: true,
      initialSize: { cols: 100, rows: 40 },
      ...scenario.start,
    };
    recording.step("start");
    let current = await launches.track(startCodex(options));
    sessions.push(current);
    recording.attach(current);
    saveBlockedScreens(current, target);
    const context: CodexScenarioContext = {
      get session() {
        return current;
      },
      recording,
      project,
      sandbox,
      resume: async () => {
        // `stop()` keeps the session record a resume reads; `teardown()` would remove it.
        recording.step("stop");
        await current.stop();
        sessions.splice(sessions.indexOf(current), 1);
        recording.step("resume");
        current = await launches.track(
          resumeCodex({
            elwoodSessionId: current.elwoodSessionId,
            cwd: project.cwd,
            stateDir: project.stateDir,
            ...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
            ...(options.approvalPolicy === undefined
              ? {}
              : { approvalPolicy: options.approvalPolicy }),
            autotrust: true,
          }),
        );
        sessions.push(current);
        recording.attach(current);
        saveBlockedScreens(current, target);
        return current;
      },
    };
    try {
      await scenario.run(context);
    } finally {
      if (recording.seen("step", "timed out")) saveScreen(current, target, "timed-out");
      entries = recording.finish();
      writeSurvey(target, entries);
      writeRawSurvey(target, recording.raw());
    }
  });
  return entries;
}
