/**
 * The committed signal-survey fixtures (C-E2E-56, PRD §12): the newest recorded versions hold
 * one fixture per scenario (per Code Mode for Claude), so a missing one is noticed, and every line
 * of every fixture is a survey entry and passes the content check, so a fixture refreshed by hand
 * cannot land with content in it.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { claudeScenarios } from "../../../e2e/survey/claude-scenarios.ts";
import { codexScenarios } from "../../../e2e/survey/codex-scenarios.ts";
import { contentLeaks } from "../../../e2e/survey/content-free.ts";
import { isSurveyEntry } from "../../../e2e/survey/entry.ts";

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

/** The newest survey of each CLI; a new recording updates these. */
const newestClaude = "claude-2.1.341";
const newestCodex = "codex-0.175.0";

describe("C-E2E-56 committed survey fixtures", () => {
  test("hold one fixture per scenario for the newest recorded versions", () => {
    const signals = (dir: string, names: readonly string[]) =>
      names.map((name) => join(dir, "signals", `${name}.jsonl`)).sort();
    const claude = claudeScenarios.flatMap(({ name }) => [
      `${name}.code-mode-off`,
      `${name}.code-mode-on`,
    ]);
    const codex = codexScenarios.map(({ name }) => name);
    expect(files.filter((file) => file.startsWith(`${newestClaude}/`)).sort()).toEqual(
      signals(newestClaude, claude),
    );
    expect(files.filter((file) => file.startsWith(`${newestCodex}/`)).sort()).toEqual(
      signals(newestCodex, codex),
    );
  });

  test.each(files)("%s holds only content-free survey entries", (file) => {
    const lines = readFileSync(join(fixturesRoot, file), "utf8").trim().split("\n");
    const entries = lines.map((line) => JSON.parse(line) as unknown);
    expect(entries.filter((entry) => !isSurveyEntry(entry))).toEqual([]);
    expect(contentLeaks(entries.filter(isSurveyEntry))).toEqual([]);
  });
});
