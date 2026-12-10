/**
 * What both CLIs' signal-survey runners share (C-E2E-56, PRD §12): the terminal size every start
 * and resume uses, the redactor for scratch paths in titles, the order in which a scenario's
 * recording is finished and saved, and the report of what every recording must show.
 */

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { E2eProject } from "../helpers.ts";
import type { E2eSession } from "../session-events.ts";
import { contentLeaks } from "./content-free.ts";
import { type SurveyTarget, saveScreen, writeRawSurvey, writeSurvey } from "./output.ts";
import type { SignalRecording, SurveyEntry } from "./recorder.ts";
import { timedOutStep } from "./waits.ts";

/** The terminal size of every surveyed start and resume, so recordings compare across them. */
export const surveySize = { cols: 100, rows: 40 } as const;

/** The step recorded when a scenario's steps threw. */
export const failedStep = "failed";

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

/**
 * Runs a scenario's steps, then finishes the recording and saves it while the session still
 * runs: the screen on a failure or a soft timeout, the raw recording always, and the fixture only
 * when the steps finished. A failure is recorded as a step and rethrown. The caller stops the
 * session afterwards.
 */
export async function recordScenario(
  recording: SignalRecording,
  target: SurveyTarget,
  session: () => E2eSession | undefined,
  steps: () => Promise<void>,
): Promise<readonly SurveyEntry[]> {
  let failure: { readonly error: unknown } | undefined;
  try {
    await steps();
  } catch (error) {
    failure = { error };
    recording.step(failedStep);
  }
  const current = session();
  if (current !== undefined && failure !== undefined) saveScreen(current, target, "failed");
  else if (current !== undefined && recording.seen("step", timedOutStep))
    saveScreen(current, target, "timed-out");
  const entries = recording.finish();
  writeRawSurvey(target, recording.raw());
  if (failure !== undefined) throw failure.error;
  writeSurvey(target, entries);
  return entries;
}

export type RecordingReport = {
  /** What the recording lacks or leaks; empty when it passes. Leaks are named by place only. */
  readonly problems: readonly string[];
  /** One line for the test's diagnostics, naming what each soft timeout waited for. */
  readonly diagnostic: string;
};

/** What every recording must show: at least one hook, one `logName` record, and no content. */
export function recordingReport(
  entries: readonly SurveyEntry[],
  scenario: string,
  logName: string,
): RecordingReport {
  const sources = new Set(entries.map((entry) => entry.source));
  const leaks = contentLeaks(entries);
  const problems = [
    ...(sources.has("hook") ? [] : [`${scenario} recorded no hook`]),
    ...(sources.has("log") ? [] : [`${scenario} recorded no ${logName} record`]),
    ...(leaks.length === 0 ? [] : [`${scenario} recorded content at ${leaks.join("; ")}`]),
  ];
  const waits = entries
    .filter((entry) => entry.source === "step" && entry.name === timedOutStep)
    .map((entry) => (entry.detail as { waitingFor?: unknown } | undefined)?.waitingFor);
  const timeouts = waits.length === 0 ? "no soft timeouts" : `timed out on ${waits.join(", ")}`;
  return { problems, diagnostic: `${scenario}: ${entries.length} entries, ${timeouts}` };
}
