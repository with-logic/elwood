/**
 * Where the signal survey (C-E2E-56, PRD §12) writes its recordings: one JSONL file per scenario
 * under `<ELWOOD_SURVEY_DIR>/<agent>-<version>/signals/`. Pointing `ELWOOD_SURVEY_DIR` at
 * `tests/fixtures` refreshes the committed fixtures; unset, the survey records and checks but
 * writes nothing, so an ordinary e2e run leaves the tree clean. With `ELWOOD_SURVEY_SCREENS`
 * set, the screen at each `blocked` status and after a soft timeout is saved there too, for a
 * person to name the prompt; screens can hold account details, so they never go into fixtures.
 * With `ELWOOD_SURVEY_RAW` set, each raw recording is saved as `<dir>/<agent>-<version>/
 * <scenario>.jsonl` (owner-only), so `rescrub.ts` can rebuild the fixtures without a CLI run. Raw
 * recordings hold prompts, replies and paths: keep that directory outside the repository.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ElwoodAgentSession } from "../../../src/index.ts";
import type { SurveyEntry } from "./recorder.ts";

export type SurveyTarget = {
  readonly agent: "claude" | "codex";
  readonly version: string;
  readonly scenario: string;
};

/** Writes a scenario's entries and returns the file, or undefined when no directory is set. */
export function writeSurvey(
  target: SurveyTarget,
  entries: readonly SurveyEntry[],
): string | undefined {
  const root = process.env["ELWOOD_SURVEY_DIR"];
  if (root === undefined || root === "") return undefined;
  const dir = join(resolve(root), `${target.agent}-${target.version}`, "signals");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${target.scenario}.jsonl`);
  writeFileSync(file, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  return file;
}

/** Saves a raw recording (see the file comment) when `ELWOOD_SURVEY_RAW` is set. */
export function writeRawSurvey(target: SurveyTarget, raw: readonly SurveyEntry[]): void {
  const root = process.env["ELWOOD_SURVEY_RAW"];
  if (root === undefined || root === "") return;
  const dir = join(resolve(root), `${target.agent}-${target.version}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const body = raw.map((entry) => JSON.stringify(entry)).join("\n");
  writeFileSync(join(dir, `${target.scenario}.jsonl`), `${body}\n`, { mode: 0o600 });
}

/** Saves the session's screen as `<scenario>.<label>.txt`, when `ELWOOD_SURVEY_SCREENS` is set. */
export function saveScreen(session: ElwoodAgentSession, target: SurveyTarget, label: string): void {
  const root = process.env["ELWOOD_SURVEY_SCREENS"];
  if (root === undefined || root === "") return;
  const dir = join(resolve(root), `${target.agent}-${target.version}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${target.scenario}.${label}.txt`), session.terminal.snapshot().text);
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
