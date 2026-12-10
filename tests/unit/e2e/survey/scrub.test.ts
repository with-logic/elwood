/**
 * The signal survey's scrubber and re-scrub (C-E2E-56, PRD §12): a raw recording becomes its
 * content-free fixture with ids numbered in recorded order, titles reduced to fixed parts and
 * repeats dropped, and the saved raw recordings rebuild the fixtures without a CLI run.
 */

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { SurveyEntry } from "../../../e2e/survey/recorder.ts";
import { rescrubAll } from "../../../e2e/survey/rescrub.ts";
import { scrub } from "../../../e2e/survey/scrub.ts";

const raw: SurveyEntry[] = [
  {
    atMs: 30,
    source: "hook",
    name: "Stop",
    detail: { turn_id: "b", last_assistant_message: "OK" },
  },
  {
    atMs: 10,
    source: "log",
    name: "event_msg/task_started",
    detail: { payload: { turn_id: "a" } },
  },
  { atMs: 20, source: "log", name: "world_state", detail: { payload: null, type: null } },
  {
    atMs: 40,
    source: "terminal",
    name: "title",
    detail: { glyph: "none", title: "Fix | <project>" },
  },
  {
    atMs: 50,
    source: "terminal",
    name: "title",
    detail: { glyph: "none", title: "Add | <project>", replayed: true },
  },
  { atMs: 60, source: "terminal", name: "bracketed-paste", detail: { on: true } },
  { atMs: 70, source: "step", name: "send prompt", detail: { codeMode: false } },
  { atMs: 80, source: "status", name: "ready" },
  { atMs: 85, source: "warning", name: "two words" },
  { atMs: 90, source: "log", name: "untimed", detail: { type: "untimed" }, timedAtRead: true },
];

describe("C-E2E-56 survey scrubber", () => {
  test("scrubs each source its own way, numbers ids in recorded order, drops repeated titles", () => {
    expect(scrub(raw)).toEqual([
      {
        atMs: 10,
        source: "log",
        name: "event_msg/task_started",
        detail: { payload: { turn_id: "id#2" } },
      },
      { atMs: 20, source: "log", name: "world_state", detail: { keys: ["payload", "type"] } },
      {
        atMs: 30,
        source: "hook",
        name: "Stop",
        detail: { last_assistant_message: "<text:2>", turn_id: "id#1" },
      },
      {
        atMs: 40,
        source: "terminal",
        name: "title",
        detail: { glyph: "none", text: "<text:3> | <project>" },
      },
      { atMs: 60, source: "terminal", name: "bracketed-paste", detail: { on: true } },
      { atMs: 70, source: "step", name: "send prompt", detail: { codeMode: false } },
      { atMs: 80, source: "status", name: "ready" },
      { atMs: 85, source: "warning", name: "<text:9>" },
      {
        atMs: 90,
        source: "log",
        name: "untimed",
        detail: { type: "untimed" },
        timedAtRead: true,
      },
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
    // A step is the survey's own words, kept as recorded, so the check is what refuses it.
    const leaky: SurveyEntry = {
      atMs: 0,
      source: "step",
      name: "said",
      detail: { prompt: "hi there" },
    };
    writeFileSync(join(rawDir, "leaky.jsonl"), `${lines([leaky])}\n`);
    const notEntries = [
      { atMs: 0, source: "elsewhere", name: "x" },
      { atMs: 0, source: "terminal", name: "title", detail: null },
      { atMs: "0", source: "hook", name: "Stop" },
    ];
    writeFileSync(
      join(rawDir, "bad.jsonl"),
      `${notEntries.map((e) => JSON.stringify(e)).join("\n")}\n`,
    );
    writeFileSync(join(rawDir, "notes.txt"), "ignored");
    const fixtures = join(root, "fixtures");
    expect(rescrubAll(join(root, "raw"), fixtures)).toEqual([
      "codex-0.1.0/bad.jsonl: not a survey entry at line 1, 2, 3",
      "codex-0.1.0/leaky.jsonl: <entry>:<name> (4 chars)",
      "codex-0.1.0/leaky.jsonl: <entry>:<name>:prompt (8 chars)",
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

  test("skips what is not an agent's recordings and refuses lines that are not entries", () => {
    const root = mkdtempSync(join(tmpdir(), "elwood-rescrub-"));
    dirs.push(root);
    const rawRoot = join(root, "raw");
    mkdirSync(join(rawRoot, "claude-2.0.0"), { recursive: true });
    mkdirSync(join(rawRoot, "notes"));
    writeFileSync(join(rawRoot, "README.md"), "notes");
    writeFileSync(join(rawRoot, "notes", "plain.jsonl"), `${JSON.stringify(raw[0])}\n`);
    const good = JSON.stringify({ atMs: 0, source: "status", name: "ready" });
    writeFileSync(join(rawRoot, "claude-2.0.0", "plain.code-mode-on.jsonl"), `${good}\n`);
    writeFileSync(
      join(rawRoot, "claude-2.0.0", "bad.jsonl"),
      `${good}\nnot json\n${JSON.stringify({ t: 0, source: "hook", name: "Stop" })}\n`,
    );
    const fixtures = join(root, "fixtures");
    expect(rescrubAll(rawRoot, fixtures)).toEqual([
      "claude-2.0.0/bad.jsonl: not a survey entry at line 2, 3",
    ]);
    expect(readdirSync(fixtures)).toEqual(["claude-2.0.0"]);
    expect(readdirSync(join(fixtures, "claude-2.0.0", "signals"))).toEqual([
      "plain.code-mode-on.jsonl",
    ]);
  });
});
