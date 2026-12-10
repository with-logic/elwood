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
 * Raw recordings and screens are written owner-only, and a root inside the repository is refused.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ElwoodAgentSession } from "../../../src/index.ts";
import { contentLeaks } from "./content-free.ts";
import type { SurveyEntry } from "./recorder.ts";

export type SurveyTarget = {
  readonly agent: "claude" | "codex";
  readonly version: string;
  /** The recording's file name without `.jsonl`: the scenario, and for Claude its Code Mode. */
  readonly fileStem: string;
};

const repositoryRoot = resolve(import.meta.dirname, "../../..");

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
  const dir = join(resolve(root), `${target.agent}-${target.version}`, "signals");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${target.fileStem}.jsonl`), jsonl(entries));
  return [];
}

/** Writes the fixture when `ELWOOD_SURVEY_FIXTURES_DIR` is set; a leaking one is not written. */
export function writeSurvey(target: SurveyTarget, entries: readonly SurveyEntry[]): void {
  const root = process.env["ELWOOD_SURVEY_FIXTURES_DIR"];
  if (root !== undefined && root !== "") writeFixture(root, target, entries);
}

/** The private directory for `target` under the root `variable` names, if it is set. */
function privateDir(variable: string, target: SurveyTarget): string | undefined {
  const root = process.env[variable];
  if (root === undefined || root === "") return undefined;
  const fromRepository = relative(repositoryRoot, resolve(root));
  const outside = fromRepository === ".." || fromRepository.startsWith(`..${sep}`);
  if (!(outside || isAbsolute(fromRepository)))
    throw new Error(`${variable} must be outside the repository: it holds session content.`);
  const dir = join(resolve(root), `${target.agent}-${target.version}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Saves a raw recording (see the file comment) when `ELWOOD_SURVEY_RAW_DIR` is set. */
export function writeRawSurvey(target: SurveyTarget, raw: readonly SurveyEntry[]): void {
  const dir = privateDir("ELWOOD_SURVEY_RAW_DIR", target);
  if (dir !== undefined)
    writeFileSync(join(dir, `${target.fileStem}.jsonl`), jsonl(raw), { mode: 0o600 });
}

/** Saves the screen as `<scenario>.<label>.txt` when `ELWOOD_SURVEY_SCREENS_DIR` is set. */
export function saveScreen(session: ElwoodAgentSession, target: SurveyTarget, label: string): void {
  const dir = privateDir("ELWOOD_SURVEY_SCREENS_DIR", target);
  if (dir === undefined) return;
  const file = join(dir, `${target.fileStem}.${label}.txt`);
  writeFileSync(file, session.terminal.snapshot().text, { mode: 0o600 });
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
