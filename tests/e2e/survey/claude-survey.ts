/**
 * Runs one signal-survey scenario on a real Claude (C-E2E-56, PRD §12): a scratch project, one
 * session started (and resumed, if the scenario asks) with a recorder attached, the scenario's
 * steps, then the recording written and the session torn down. Code Mode is set explicitly in
 * the launch shell, after the user's own startup files, so a user's setting cannot change what a
 * scenario records. Every scenario runs with it off and with it on, since Elwood supports Claude
 * either way, and each recording is named for its mode.
 */

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import {
  type ClaudeSessionApi,
  resumeClaude,
  type StartClaudeOptions,
  startClaude,
} from "../../../src/index.ts";
import { useExportingZdotdir } from "../exporting-zdotdir.ts";
import { cleanup, type E2eProject, makeProject } from "../helpers.ts";
import {
  type SurveyTarget,
  saveBlockedScreens,
  saveScreen,
  writeRawSurvey,
  writeSurvey,
} from "./output.ts";
import { SignalRecording, type SurveyEntry } from "./recorder.ts";

export type ClaudeScenarioContext = {
  readonly session: ClaudeSessionApi;
  readonly recording: SignalRecording;
  readonly project: E2eProject;
  /** Tears the session down and resumes it, recording both. */
  resume(): Promise<ClaudeSessionApi>;
};

/** Claude Code's experimental Code Mode, set by `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE`. */
export type CodeMode = "off" | "on";

export type ClaudeScenario = {
  readonly name: string;
  readonly start?: Partial<Omit<StartClaudeOptions, "cwd" | "stateDir">>;
  run(context: ClaudeScenarioContext): Promise<void>;
};

/** Replaces the scratch paths a title may carry with placeholders. */
function redactor(project: E2eProject): (text: string) => string {
  const pairs: [string, string][] = [
    [realpathSync(project.cwd), "<project>"],
    [project.cwd, "<project>"],
    [homedir(), "<home>"],
    [basename(project.cwd), "<project>"],
  ];
  return (text) => pairs.reduce((out, [path, mark]) => out.split(path).join(mark), text);
}

/** Runs a scenario against the Claude on `PATH` under one Code Mode and returns its entries. */
export async function surveyClaude(
  version: string,
  scenario: ClaudeScenario,
  mode: CodeMode,
): Promise<readonly SurveyEntry[]> {
  const project = makeProject("claude");
  const codeMode = mode === "on" ? "1" : "0";
  const target: SurveyTarget = {
    agent: "claude",
    version,
    scenario: `${scenario.name}.code-mode-${mode}`,
  };
  const restoreZdotdir = useExportingZdotdir(
    project.cwd,
    `export CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=${codeMode}`,
  );
  const recording = new SignalRecording(redactor(project));
  const options: StartClaudeOptions = {
    cwd: project.cwd,
    stateDir: project.stateDir,
    permissionMode: "bypassPermissions",
    // The cheapest model: the signals do not depend on it, and the survey runs on a shared quota.
    model: "haiku",
    autotrust: true,
    env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: codeMode },
    initialSize: { cols: 100, rows: 40 },
    ...scenario.start,
  };
  let current: ClaudeSessionApi | undefined;
  let entries: readonly SurveyEntry[] = [];
  try {
    recording.step("start", { codeMode: mode === "on" });
    current = await startClaude(options);
    recording.attach(current);
    saveBlockedScreens(current, target);
    const first = current;
    await scenario.run({
      get session() {
        return current ?? first;
      },
      recording,
      project,
      resume: async () => {
        // `stop()` keeps the session record a resume reads; `teardown()` would remove it.
        recording.step("stop");
        await first.stop();
        current = undefined;
        recording.step("resume");
        current = await resumeClaude({
          elwoodSessionId: first.elwoodSessionId,
          cwd: project.cwd,
          stateDir: project.stateDir,
          env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: codeMode },
        });
        recording.attach(current);
        saveBlockedScreens(current, target);
        return current;
      },
    });
  } finally {
    if (current !== undefined && recording.seen("step", "timed out"))
      saveScreen(current, target, "timed-out");
    entries = recording.finish();
    writeSurvey(target, entries);
    writeRawSurvey(target, recording.raw());
    await cleanup(current);
    restoreZdotdir();
  }
  return entries;
}
