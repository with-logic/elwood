/**
 * Runs one signal-survey scenario on a real Codex (C-E2E-56, PRD §12): a private Codex home, one
 * session started (and resumed, if the scenario asks) at the survey's size with a recorder
 * attached, the scenario's steps, then the recording saved (`run.ts`) and the scratch removed the
 * way every real-Codex test ends.
 */

import {
  type CodexSessionApi,
  type ResumeCodexOptions,
  resumeCodex,
  type StartCodexOptions,
  startCodex,
} from "../../../src/index.ts";
import {
  codexCanaryPermissions,
  verifyCodexCanaryPermissions,
} from "../canary/codex-permissions.ts";
import { smallModelCodexConfig } from "../codex-small-model-config.ts";
import { codexLaunches, runCodexTest } from "../codex-test-end.ts";
import type { CodexSandbox, E2eProject } from "../helpers.ts";
import { makeProject } from "../helpers.ts";
import { sandboxedCodexHome } from "../scratch.ts";
import { eventSource } from "../session-events.ts";
import { type SurveyTarget, saveBlockedScreens } from "./output.ts";
import { SignalRecording, type SurveyEntry } from "./recorder.ts";
import { recordScenario, redactor, surveySize } from "./run.ts";

export type CodexScenarioContext = {
  readonly session: CodexSessionApi;
  readonly recording: SignalRecording;
  readonly project: E2eProject;
  readonly sandbox: CodexSandbox;
  /** True requires decision evidence for the canary. Ordinary surveys record the observed signals. */
  readonly canary: boolean;
  /** Stops the session, keeping its record, and resumes it; both are recorded. */
  resume(effort?: ResumeCodexOptions["reasoningEffort"]): Promise<CodexSessionApi>;
};

export type CodexScenario = {
  readonly name: string;
  /** Start options; the survey owns the folder, state dir, terminal size and filesystem sandbox. */
  readonly start?: Partial<Omit<StartCodexOptions, "cwd" | "stateDir" | "initialSize" | "sandbox">>;
  /** Prepares the temporary project or the private Codex sandbox before launch. */
  readonly prepare?: (project: E2eProject, sandbox: CodexSandbox) => void;
  /** Observe a newly returned start or resume before its deferred launch warnings fire. */
  readonly onLaunch?: (session: CodexSessionApi) => void;
  run(context: CodexScenarioContext): Promise<void>;
};

/** Runs a scenario against the Codex on `PATH` (pinned by the caller) and returns its entries. */
export async function surveyCodex(
  version: string,
  scenario: CodexScenario,
  canary?: {
    readonly binary: string;
    readonly beforeRecording?: (session: CodexSessionApi) => Promise<void>;
  },
): Promise<readonly SurveyEntry[]> {
  const project = makeProject("codex");
  const target: SurveyTarget = { agent: "codex", version, fileStem: scenario.name };
  const config = smallModelCodexConfig + (canary ? codexCanaryPermissions : "");
  const sandbox = sandboxedCodexHome(project, config);
  const launches = codexLaunches();
  const sessions: CodexSessionApi[] = [];
  const recording = new SignalRecording(redactor(project, [[sandbox.home, "<codex-home>"]]), [
    sandbox.home,
  ]);
  const options: StartCodexOptions = {
    cwd: project.cwd,
    stateDir: project.stateDir,
    approvalPolicy: "never",
    autotrust: true,
    ...scenario.start,
    // The legacy --sandbox option overrides named permissions, including on resume.
    ...(canary ? {} : { sandbox: "read-only" as const }),
    initialSize: surveySize,
  };
  let current: CodexSessionApi | undefined;
  const track = (session: CodexSessionApi) => {
    current = session;
    scenario.onLaunch?.(session);
    sessions.push(session);
    recording.attach(eventSource(session), session.statusDecisions());
    saveBlockedScreens(session, target);
    return session;
  };
  const resume = async (from: CodexSessionApi, effort?: ResumeCodexOptions["reasoningEffort"]) => {
    recording.step("stop");
    await from.stop();
    sessions.splice(sessions.indexOf(from), 1);
    recording.step("resume");
    const { sandbox: mode, approvalPolicy } = options;
    return track(
      await launches.track(
        resumeCodex({
          elwoodSessionId: from.elwoodSessionId,
          cwd: project.cwd,
          stateDir: project.stateDir,
          initialSize: surveySize,
          autotrust: true,
          ...(effort === undefined ? {} : { reasoningEffort: effort }),
          ...(mode === undefined ? {} : { sandbox: mode }),
          ...(approvalPolicy === undefined ? {} : { approvalPolicy }),
        }),
      ),
    );
  };
  let entries: readonly SurveyEntry[] = [];
  await runCodexTest({ sessions: () => sessions, sandbox, launches }, async () => {
    entries = await recordScenario(
      recording,
      target,
      () => current,
      async () => {
        scenario.prepare?.(project, sandbox);
        if (canary)
          verifyCodexCanaryPermissions({
            binary: canary.binary,
            cwd: project.cwd,
            cliHome: sandbox.home,
          });
        // The canary declines once before recording the ordinary positive trust
        // scenario in the same workspace. Track the probe for cleanup on failure.
        if (canary?.beforeRecording) {
          const probe = await launches.track(startCodex(options));
          sessions.push(probe);
          await canary.beforeRecording(probe);
          await probe.teardown();
          sessions.pop();
        }
        recording.step("start");
        const first = track(await launches.track(startCodex(options)));
        await scenario.run({
          get session() {
            return current ?? first;
          },
          recording,
          project,
          sandbox,
          canary: canary !== undefined,
          resume: (effort) => resume(current ?? first, effort),
        });
      },
    );
  });
  return entries;
}
