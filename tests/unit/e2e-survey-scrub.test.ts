/**
 * The signal survey's scrubber and re-scrub (C-E2E-56, PRD §12): a raw recording becomes its
 * content-free fixture with ids numbered in recorded order, titles reduced to fixed parts and
 * repeats dropped, and the saved raw recordings rebuild the fixtures without a CLI run.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { SurveyEntry } from "../e2e/survey/recorder.ts";
import { rescrubAll } from "../e2e/survey/rescrub.ts";
import { scrub } from "../e2e/survey/scrub.ts";

const raw: SurveyEntry[] = [
  { t: 30, source: "hook", name: "Stop", detail: { turn_id: "b", last_assistant_message: "OK" } },
  { t: 10, source: "log", name: "event_msg/task_started", detail: { payload: { turn_id: "a" } } },
  { t: 20, source: "log", name: "world_state", detail: { payload: null, type: null } },
  { t: 40, source: "terminal", name: "title", detail: { glyph: "none", title: "Fix | <project>" } },
  {
    t: 50,
    source: "terminal",
    name: "title",
    detail: { glyph: "none", title: "Add | <project>", replayed: true },
  },
  { t: 60, source: "terminal", name: "bracketed-paste", detail: { on: true } },
  { t: 70, source: "step", name: "said", detail: { prompt: "Reply with OK" } },
  { t: 80, source: "status", name: "ready" },
];

describe("C-E2E-56 survey scrubber", () => {
  test("scrubs each source its own way, numbers ids in recorded order, drops repeated titles", () => {
    expect(scrub(raw)).toEqual([
      {
        t: 10,
        source: "log",
        name: "event_msg/task_started",
        detail: { payload: { turn_id: "id#2" } },
      },
      { t: 20, source: "log", name: "world_state", detail: { keys: ["payload", "type"] } },
      {
        t: 30,
        source: "hook",
        name: "Stop",
        detail: { last_assistant_message: "<text:2>", turn_id: "id#1" },
      },
      {
        t: 40,
        source: "terminal",
        name: "title",
        detail: { glyph: "none", text: "<text:3> | <project>" },
      },
      { t: 60, source: "terminal", name: "bracketed-paste", detail: { on: true } },
      { t: 70, source: "step", name: "said", detail: { prompt: "Reply with OK" } },
      { t: 80, source: "status", name: "ready" },
    ]);
  });
});

describe("C-E2E-56 survey re-scrub", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  test("rebuilds each fixture from its raw recording and refuses one that would leak", () => {
    const root = mkdtempSync(join(tmpdir(), "elwood-rescrub-"));
    dirs.push(root);
    const rawDir = join(root, "raw", "codex-0.1.0");
    mkdirSync(rawDir, { recursive: true });
    const lines = (entries: SurveyEntry[]) => entries.map((e) => JSON.stringify(e)).join("\n");
    writeFileSync(join(rawDir, "plain.jsonl"), `${lines(raw)}\n`);
    const leaky: SurveyEntry = {
      t: 0,
      source: "hook",
      name: "Stop",
      detail: { tool_name: "mcp__x" },
    };
    writeFileSync(join(rawDir, "leaky.jsonl"), `${lines([leaky])}\n`);
    writeFileSync(join(rawDir, "notes.txt"), "ignored");
    const fixtures = join(root, "fixtures");
    expect(rescrubAll(join(root, "raw"), fixtures)).toEqual([
      "codex-0.1.0/leaky.jsonl: hook:Stop:tool_name (6 chars)",
    ]);
    const written = readFileSync(join(fixtures, "codex-0.1.0", "signals", "plain.jsonl"), "utf8");
    expect(
      written
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual(scrub(raw));
    expect(() => readFileSync(join(fixtures, "codex-0.1.0", "signals", "leaky.jsonl"))).toThrow();
  });
});
