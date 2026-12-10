/**
 * Rebuilds the signal-survey fixtures (C-E2E-56, PRD §12) from saved raw recordings, without
 * running a CLI: `node --no-warnings tests/e2e/survey/rescrub.ts <raw-dir> tests/fixtures`. Each
 * `<raw-dir>/<agent>-<version>/<scenario>.jsonl` becomes
 * `<fixtures>/<agent>-<version>/signals/<scenario>.jsonl` through the survey's one fixture writer
 * (`output.ts`). A recording whose fixture fails the content check is not written; neither is
 * one with a line that is not a survey entry. The run exits non-zero naming each problem by file,
 * line and place, never by content. Anything under `<raw-dir>` that is not an
 * `<agent>-<version>` directory is skipped.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type SurveyTarget, writeFixture } from "./output.ts";
import type { SurveyEntry } from "./recorder.ts";
import { scrub } from "./scrub.ts";

const targetDir = /^(claude|codex)-(\d[\w.+-]*)$/;

/** Whether a parsed line has the fields every survey entry has. */
export function isSurveyEntry(value: unknown): value is SurveyEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Readonly<Record<string, unknown>>;
  return (
    typeof entry["atMs"] === "number" &&
    typeof entry["source"] === "string" &&
    typeof entry["name"] === "string"
  );
}

/** A raw recording's entries, or the lines that are not entries. */
function readRaw(file: string): { entries: SurveyEntry[]; bad: number[] } {
  const entries: SurveyEntry[] = [];
  const bad: number[] = [];
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, index) => {
      if (line === "") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        parsed = undefined;
      }
      if (isSurveyEntry(parsed)) entries.push(parsed);
      else bad.push(index + 1);
    });
  return { entries, bad };
}

/** Scrubs every raw recording under `rawRoot` into `fixturesRoot`; returns the problems found. */
export function rescrubAll(rawRoot: string, fixturesRoot: string): string[] {
  const problems: string[] = [];
  const dirs = readdirSync(rawRoot, { withFileTypes: true }).filter(
    (entry) => entry.isDirectory() && targetDir.test(entry.name),
  );
  for (const dir of dirs.sort((a, b) => a.name.localeCompare(b.name))) {
    const [, agent, version = ""] = targetDir.exec(dir.name) ?? [];
    const files = readdirSync(join(rawRoot, dir.name)).filter((file) => file.endsWith(".jsonl"));
    for (const file of files.sort()) {
      const where = `${dir.name}/${file}`;
      const { entries, bad } = readRaw(join(rawRoot, dir.name, file));
      if (bad.length > 0) {
        problems.push(`${where}: not a survey entry at line ${bad.join(", ")}`);
        continue;
      }
      const target: SurveyTarget = {
        agent: agent === "claude" ? "claude" : "codex",
        version,
        fileStem: file.slice(0, -".jsonl".length),
      };
      const leaks = writeFixture(fixturesRoot, target, scrub(entries));
      problems.push(...leaks.map((leak) => `${where}: ${leak}`));
    }
  }
  return problems;
}

if (import.meta.main) {
  const [rawRoot, fixturesRoot] = process.argv.slice(2);
  if (rawRoot === undefined || fixturesRoot === undefined) {
    console.error("usage: rescrub.ts <raw-dir> <fixtures-dir>");
    process.exit(2);
  }
  const problems = rescrubAll(rawRoot, fixturesRoot);
  for (const problem of problems) console.error(problem);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
