/**
 * Where the signal survey (C-E2E-56, PRD §12) writes, each under a directory variable that is
 * unset by default, so an ordinary e2e run records and checks but writes nothing:
 * - `ELWOOD_SURVEY_FIXTURES_DIR`: the content-free fixtures, one JSONL file per scenario under
 *   `<dir>/<agent>-<version>/signals/`. Pointing it at `tests/fixtures` refreshes the committed
 *   ones. A fixture is written only when the scenario's steps finished and the content check
 *   passes; `writeFixture` is the one writer, also used by `rescrub.ts`.
 * - `ELWOOD_SURVEY_RAW_DIR`: each raw recording as `<dir>/<agent>-<version>/<scenario>.jsonl`, so
 *   `rescrub.ts` can rebuild the fixtures without a CLI run. Raw recordings hold prompts, replies
 *   and paths (context records and activities are reduced before this, see `recorder.ts`).
 * - `ELWOOD_SURVEY_SCREENS_DIR`: the screen at each `blocked` status, after a soft timeout and on
 *   a failure, for a person to name the prompt. Screens can hold account details.
 * Raw recordings and screens are written owner-only (`private-files.ts`), and a root inside the
 * repository is refused. Every directory and file name comes from the target, each checked to be
 * one plain path component.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ElwoodAgentSession } from "../../../src/index.ts";
import { contentLeaks } from "./content-free.ts";
import type { SurveyEntry } from "./entry.ts";
import { assertComponent, privateDir, writePrivateFile } from "./private-files.ts";

export type SurveyTarget = {
  readonly agent: "claude" | "codex";
  readonly version: string;
  /** The recording's file name without `.jsonl`: the scenario, and for Claude its Code Mode. */
  readonly fileStem: string;
};

/** The target's directory name, `<agent>-<version>`, and its file name, both checked. */
function targetNames(target: SurveyTarget, extension: string): { dir: string; file: string } {
  const dir = `${target.agent}-${target.version}`;
  const file = `${target.fileStem}${extension}`;
  assertComponent(dir, "target");
  assertComponent(file, "file name");
  return { dir, file };
}

/** What a screen is saved from: a session's terminal snapshot. */
export type ScreenSource = { readonly terminal: { snapshot(): { readonly text: string } } };

/** One JSON value per line. */
export function jsonl(entries: readonly unknown[]): string {
  return `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}

/** Writes a fixture under `root` unless it fails the content check; returns where each leak sits. */
export function writeFixture(
  root: string,
  target: SurveyTarget,
  entries: readonly SurveyEntry[],
): string[] {
  const leaks = contentLeaks(entries);
  if (leaks.length > 0) return leaks;
  const names = targetNames(target, ".jsonl");
  const dir = join(resolve(root), names.dir, "signals");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, names.file), jsonl(entries));
  return [];
}

/** Writes the fixture when `ELWOOD_SURVEY_FIXTURES_DIR` is set; a leaking one is not written. */
export function writeSurvey(target: SurveyTarget, entries: readonly SurveyEntry[]): void {
  const root = process.env["ELWOOD_SURVEY_FIXTURES_DIR"];
  if (root !== undefined && root !== "") writeFixture(root, target, entries);
}

/** Saves a raw recording (see the file comment) when `ELWOOD_SURVEY_RAW_DIR` is set. */
export function writeRawSurvey(target: SurveyTarget, raw: readonly SurveyEntry[]): void {
  const names = targetNames(target, ".jsonl");
  const dir = privateDir("ELWOOD_SURVEY_RAW_DIR", names.dir);
  if (dir !== undefined) writePrivateFile(dir, names.file, jsonl(raw));
}

/** Saves the screen as `<scenario>.<label>.txt` when `ELWOOD_SURVEY_SCREENS_DIR` is set. */
export function saveScreen(session: ScreenSource, target: SurveyTarget, label: string): void {
  const names = targetNames(target, `.${label}.txt`);
  const dir = privateDir("ELWOOD_SURVEY_SCREENS_DIR", names.dir);
  if (dir !== undefined) writePrivateFile(dir, names.file, session.terminal.snapshot().text);
}

/** Saves the screen each time `session` reports `blocked` (see `saveScreen`). */
export function saveBlockedScreens(session: ElwoodAgentSession, target: SurveyTarget): void {
  let count = 0;
  session.on("status", ({ status }) => {
    if (status !== "blocked") return;
    count += 1;
    saveScreen(session, target, `blocked-${count}`);
  });
}
