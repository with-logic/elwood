/**
 * Rebuilds the signal-survey fixtures (C-E2E-56, PRD §12) from saved raw recordings, without
 * running a CLI: `node --no-warnings tests/e2e/survey/rescrub.ts <raw-dir> tests/fixtures`. Each
 * `<raw-dir>/<agent>-<version>/<scenario>.jsonl` becomes
 * `<fixtures>/<agent>-<version>/signals/<scenario>.jsonl`. A recording whose fixture fails the
 * content check is not written, and the run exits non-zero naming where each leak sits.
 */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contentLeaks } from "./content-free.ts";
import type { SurveyEntry } from "./recorder.ts";
import { scrub } from "./scrub.ts";

/** Scrubs every raw recording under `rawRoot` into `fixturesRoot`; returns the leaks found. */
export function rescrubAll(rawRoot: string, fixturesRoot: string): string[] {
  const leaks: string[] = [];
  for (const target of readdirSync(rawRoot).sort()) {
    const files = readdirSync(join(rawRoot, target)).filter((file) => file.endsWith(".jsonl"));
    for (const file of files.sort()) {
      const raw = readFileSync(join(rawRoot, target, file), "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as SurveyEntry);
      const entries = scrub(raw);
      const found = contentLeaks(entries);
      if (found.length > 0) {
        leaks.push(...found.map((leak) => `${target}/${file}: ${leak}`));
        continue;
      }
      const dir = join(fixturesRoot, target, "signals");
      mkdirSync(dir, { recursive: true });
      const body = entries.map((entry) => JSON.stringify(entry)).join("\n");
      writeFileSync(join(dir, file), `${body}\n`);
    }
  }
  return leaks;
}

if (import.meta.main) {
  const [rawRoot, fixturesRoot] = process.argv.slice(2);
  if (rawRoot === undefined || fixturesRoot === undefined) {
    console.error("usage: rescrub.ts <raw-dir> <fixtures-dir>");
    process.exit(2);
  }
  const leaks = rescrubAll(rawRoot, fixturesRoot);
  for (const leak of leaks) console.error(leak);
  process.exitCode = leaks.length > 0 ? 1 : 0;
}
