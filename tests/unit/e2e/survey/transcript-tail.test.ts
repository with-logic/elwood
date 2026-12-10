/**
 * The signal survey's session-log tail (C-E2E-56, PRD §12): a log is read from its first line,
 * a line is handed on only once it is complete, and a line that does not parse or is still
 * unfinished at the end is reported by its length, not dropped.
 */

import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    const tail = new TranscriptTail((record) => records.push(record));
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
    const tail = new TranscriptTail((record) => records.push(record));
    tail.follow(log);
    tail.follow(log);
    expect(records).toEqual([]);
    writeFileSync(log, '{"type":"late"}\n');
    tail.stop();
    expect(records).toEqual([{ type: "late" }]);
  });
});
