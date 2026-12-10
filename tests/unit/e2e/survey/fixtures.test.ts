/**
 * The committed signal-survey fixtures (C-E2E-56, PRD §12): every line of every fixture is a
 * survey entry and passes the content check, so a fixture refreshed by hand cannot land with
 * content in it.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { contentLeaks } from "../../../e2e/survey/content-free.ts";
import { isSurveyEntry } from "../../../e2e/survey/rescrub.ts";

const fixturesRoot = resolve(import.meta.dirname, "../../../fixtures");
const files = readdirSync(fixturesRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((entry) => {
    const signals = join(fixturesRoot, entry.name, "signals");
    const names = readdirSync(join(fixturesRoot, entry.name)).includes("signals")
      ? readdirSync(signals).filter((name) => name.endsWith(".jsonl"))
      : [];
    return names.map((name) => join(entry.name, "signals", name));
  });

describe("C-E2E-56 committed survey fixtures", () => {
  test("cover both CLIs", () => {
    expect(files.some((file) => file.startsWith("claude-"))).toBe(true);
    expect(files.some((file) => file.startsWith("codex-"))).toBe(true);
  });

  test.each(files)("%s holds only content-free survey entries", (file) => {
    const lines = readFileSync(join(fixturesRoot, file), "utf8").trim().split("\n");
    const entries = lines.map((line) => JSON.parse(line) as unknown);
    expect(entries.filter((entry) => !isSurveyEntry(entry))).toEqual([]);
    expect(contentLeaks(entries.filter(isSurveyEntry))).toEqual([]);
  });
});
