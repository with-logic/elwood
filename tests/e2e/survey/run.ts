/**
 * What both CLIs' signal-survey runners share (C-E2E-56, PRD §12): the terminal size every start
 * and resume uses, the redactor for scratch paths in titles, the order in which a scenario's
 * recording is finished and saved, the report of what every recording must show, and how a
 * scenario's session is stopped.
 */

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { E2eProject } from "../helpers.ts";
import { contentLeaks } from "./content-free.ts";
import type { SurveyEntry, SurveyStep } from "./entry.ts";
import {
  type ScreenSource,
  type SurveyTarget,
  saveScreen,
  writeRawSurvey,
  writeSurvey,
} from "./output.ts";
import type { SignalRecording } from "./recorder.ts";
import { tailDiagnostic } from "./transcript-tail.ts";
import { timedOutStep } from "./waits.ts";

/** The terminal size of every surveyed start and resume, so recordings compare across them. */
export const surveySize = { cols: 100, rows: 40 } as const;

/** The step recorded when a scenario's steps threw. */
export const failedStep = "failed" satisfies SurveyStep;

/** Replaces the scratch paths a title may carry, and any `extra` pairs, with placeholders. */
export function redactor(
  project: E2eProject,
  extra: readonly (readonly [string, string])[] = [],
): (text: string) => string {
  const pairs: readonly (readonly [string, string])[] = [
    [realpathSync(project.cwd), "<project>"],
    [project.cwd, "<project>"],
    ...extra,
    [homedir(), "<home>"],
    [basename(project.cwd), "<project>"],
  ];
  return (text) => pairs.reduce((out, [path, mark]) => out.split(path).join(mark), text);
}

/** Runs `action`, collecting what it throws into `errors`; true when it finished. */
function collecting(errors: unknown[], action: () => void): boolean {
  try {
    action();
    return true;
  } catch (error) {
    errors.push(error);
    return false;
  }
}

/**
 * Runs a scenario's steps, then finishes the recording and saves it while the session still
 * runs: the screen on a failure or a soft timeout, the raw recording always, and the fixture only
 * when nothing failed. A failed step is recorded as a step. The recording is finished even when
 * saving the screen fails, and every failure is kept: one is rethrown as it was, several as one
 * `AggregateError`, the steps' own first. The caller stops the session afterwards.
 */
export async function recordScenario(
  recording: SignalRecording,
  target: SurveyTarget,
  session: () => ScreenSource | undefined,
  steps: () => Promise<void>,
): Promise<readonly SurveyEntry[]> {
  const errors: unknown[] = [];
  try {
    await steps();
  } catch (error) {
    errors.push(error);
    recording.step(failedStep);
  }
  const current = session();
  const label = errors.length > 0 ? "failed" : "timed-out";
  if (current !== undefined && (errors.length > 0 || recording.seen("step", timedOutStep)))
    collecting(errors, () => saveScreen(current, target, label));
  let entries: readonly SurveyEntry[] = [];
  collecting(errors, () => {
    entries = recording.finish();
  });
  collecting(errors, () => writeRawSurvey(target, recording.raw()));
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1)
    throw new AggregateError(errors, "The survey scenario and saving what it recorded failed.");
  writeSurvey(target, entries);
  return entries;
}

type RecordingProblem =
  | "missing hook"
  | "missing session-log record"
  | "recording content check failed";

export type RecordingReport = {
  /** A fixed label for the first failed observation; the worker may publish this alone. */
  readonly firstProblem: RecordingProblem | undefined;
  /** What the recording lacks or leaks; empty when it passes. Leaks are named by place only. */
  readonly problems: readonly string[];
  /** One line for the test's diagnostics, naming what each soft timeout waited for. */
  readonly diagnostic: string;
};

const diagnosticNames: ReadonlySet<string> = new Set(Object.values(tailDiagnostic));

/**
 * What every recording must show: at least one hook, one `logName` record the CLI wrote (the
 * tail's own reports about a log, such as a refused or unparsed one, do not count), and no content.
 */
export function recordingReport(
  entries: readonly SurveyEntry[],
  scenario: string,
  logName: string,
): RecordingReport {
  const sources = new Set(entries.map((entry) => entry.source));
  const logged = entries.some(
    (entry) => entry.source === "log" && !diagnosticNames.has(entry.name),
  );
  const leaks = contentLeaks(entries);
  const problems = new Map<RecordingProblem, string>();
  if (!sources.has("hook")) problems.set("missing hook", `${scenario} recorded no hook`);
  if (!logged)
    problems.set("missing session-log record", `${scenario} recorded no ${logName} record`);
  if (leaks.length)
    problems.set(
      "recording content check failed",
      `${scenario} recorded content at ${leaks.join("; ")}`,
    );
  const waits = entries
    .filter((entry) => entry.source === "step" && entry.name === timedOutStep)
    .map((entry) => (entry.detail as { waitingFor?: unknown } | undefined)?.waitingFor);
  const timeouts = waits.length === 0 ? "no soft timeouts" : `timed out on ${waits.join(", ")}`;
  return {
    firstProblem: problems.keys().next().value,
    problems: [...problems.values()],
    diagnostic: `${scenario}: ${entries.length} entries, ${timeouts}`,
  };
}

/**
 * Runs a scenario, then stops its session. A stop that was not confirmed fails the run, keeping
 * the scenario's own error beside it, and calls `onUnconfirmed`: the CLI may still be running in
 * the private home that later scenarios share, so the runner can refuse them.
 */
export async function runThenStop<T>(
  run: () => Promise<T>,
  stop: () => Promise<boolean>,
  onUnconfirmed: () => void,
): Promise<T> {
  let outcome: { readonly value: T } | { readonly error: unknown };
  try {
    outcome = { value: await run() };
  } catch (error) {
    outcome = { error };
  }
  if (!(await stop())) {
    onUnconfirmed();
    const unconfirmed = new Error("The session's stop was not confirmed; its CLI may still run.");
    throw "error" in outcome
      ? new AggregateError(
          [outcome.error, unconfirmed],
          "The scenario and its session's stop failed.",
        )
      : unconfirmed;
  }
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
}
