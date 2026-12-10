/**
 * The signal survey's session-log tail (C-E2E-56, PRD §12): a log is read from its first line,
 * a line is handed on only once it is complete, and a line that does not parse, is longer than
 * 1 MiB, or is still unfinished at the end is reported by its length, not dropped. Only a regular
 * file under a CLI home is read; anything else is reported once as refused.
 */

import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TranscriptTail } from "../../../e2e/survey/transcript-tail.ts";

describe("C-E2E-56 survey log tail", () => {
  let dir = "";
  beforeEach(() => {
    vi.useFakeTimers();
    dir = mkdtempSync(join(tmpdir(), "elwood-tail-"));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  test("reads from the first line, waits for a line to finish, and reports bad lines", () => {
    const log = join(dir, "log.jsonl");
    writeFileSync(log, '{"type":"first"}\n{"type":"second"}\n');
    const records: unknown[] = [];
    const tail = new TranscriptTail((record) => records.push(record), [dir]);
    tail.follow(log);
    expect(records).toEqual([{ type: "first" }, { type: "second" }]);
    appendFileSync(log, '{"type":"thi');
    vi.advanceTimersByTime(200);
    expect(records).toHaveLength(2);
    appendFileSync(log, 'rd"}\nnot json\n{"type":"cut');
    vi.advanceTimersByTime(200);
    tail.stop();
    expect(records.slice(2)).toEqual([
      { type: "third" },
      { type: "<unparsed-line>", length: 8 },
      { type: "<unfinished-line>", length: 12 },
    ]);
  });

  test("reads a log first named before it is written", () => {
    const log = join(dir, "later.jsonl");
    const records: unknown[] = [];
    const tail = new TranscriptTail((record) => records.push(record), [dir]);
    tail.follow(log);
    tail.follow(log);
    expect(records).toEqual([]);
    writeFileSync(log, '{"type":"late"}\n');
    tail.stop();
    expect(records).toEqual([{ type: "late" }]);
  });

  test("refuses a symlink, a directory and a file outside the CLI homes, reading none", () => {
    const home = join(dir, "home");
    mkdirSync(home);
    const outside = join(dir, "outside.jsonl");
    writeFileSync(outside, '{"type":"secret"}\n');
    const link = join(home, "link.jsonl");
    symlinkSync(outside, link);
    const records: unknown[] = [];
    const tail = new TranscriptTail((record) => records.push(record), [home]);
    tail.follow(link);
    tail.follow(home);
    tail.follow(outside);
    tail.stop();
    expect(records).toEqual([
      { type: "<refused-log>", regularFile: false, underCliHome: false },
      { type: "<refused-log>", regularFile: false, underCliHome: false },
      { type: "<refused-log>", regularFile: true, underCliHome: false },
    ]);
  });

  test("reads a long log in bounded chunks and reports a line over 1 MiB by its length", () => {
    const log = join(dir, "long.jsonl");
    const big = "x".repeat((1 << 20) + 10);
    const filler = `{"type":"filler","text":"${"y".repeat(600_000)}"}`;
    writeFileSync(log, `${filler}\n${filler}\n${big}\n{"type":"after"}\n${big}`);
    const records: { type?: unknown; length?: unknown }[] = [];
    const tail = new TranscriptTail((record) => records.push(record as never), [dir]);
    tail.follow(log);
    expect(records.map(({ type }) => type)).toEqual(["filler"]);
    tail.stop();
    expect(records.map(({ type }) => type)).toEqual([
      "filler",
      "filler",
      "<oversized-line>",
      "after",
      "<oversized-line>",
    ]);
    expect(records[2]?.length).toBeGreaterThan(1 << 20);
  });
});
