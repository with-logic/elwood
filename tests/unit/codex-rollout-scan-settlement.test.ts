/** A Codex rollout poll settles only after a successful read to committed EOF (C-CODEX-30). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { CodexRolloutCursor } from "../../src/codex/transcript/rollout-cursor.ts";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/watcher.ts";
import {
  resetByteReaderForTests,
  setByteReaderForTests,
} from "../../src/core/transcript/cursor-io.ts";
import { surveyTurn } from "../helpers/survey-turn.ts";
import { tempDirForUnit } from "./helpers.ts";

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  resetByteReaderForTests();
  vi.useRealTimers();
});

const header = '{"type":"session_meta","payload":{"id":"root"}}\n';
const recorded = surveyTurn("codex-0.175.0/signals/plain-turn");
const started = recorded("log", "event_msg/task_started");
const ended = recorded("log", "event_msg/task_complete");

function watch(prefix = header, deliver = vi.fn()) {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  writeFileSync(path, prefix, { mode: 0o600 });
  const scans: boolean[][] = [];
  const onDrop = vi.fn();
  const onReadError = vi.fn();
  const watcher = new CodexTranscriptWatcher("elwood", deliver, {
    scanIntervalMs: 250,
    onDrop,
    onReadError,
    onScan: (caughtUp) => scans.push([caughtUp(), caughtUp()]),
  });
  onTestFinished(() => watcher.finish());
  const turn = watcher.observe(path, "root", true);
  return { path, scans, turn, deliver, onDrop, onReadError, watcher };
}

test("C-CODEX-30 a failed startup poll uses one guarded read and later catches up", async () => {
  const { path, scans, turn, deliver, onReadError } = watch(
    `${header}${JSON.stringify(started)}\n${JSON.stringify(ended)}\n`,
  );
  expect(turn?.state).toBe("ended");
  appendFileSync(path, `${JSON.stringify(started)}\n`);
  const readFault = () => {
    throw Object.assign(new Error("local read fault"), { code: "EIO" });
  };
  const bytes = vi.fn(readFault);
  setByteReaderForTests(bytes);
  using eof = vi.spyOn(CodexRolloutCursor.prototype, "atCommittedEnd");
  // An EOF check after the failed scan would perform a second guarded read.
  eof.mockImplementation(readFault);
  await vi.advanceTimersByTimeAsync(250);
  expect(onReadError.mock.calls).toEqual([
    [{ path, elwoodSessionId: "elwood", lastErrorCode: "EIO" }],
  ]);
  await vi.advanceTimersByTimeAsync(250);
  expect(onReadError).toHaveBeenCalledTimes(2);
  expect(bytes).toHaveBeenCalledTimes(2);
  expect(eof).not.toHaveBeenCalled();
  expect(scans).toEqual([
    [false, false],
    [false, false],
  ]);
  expect(deliver).not.toHaveBeenCalled();

  eof.mockRestore();
  resetByteReaderForTests();
  await vi.advanceTimersByTimeAsync(250);
  expect(onReadError).toHaveBeenCalledTimes(2);
  expect(scans.at(-1)).toEqual([true, true]);
  expect(deliver).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ item: started }),
    false,
    true,
  );
});

test("C-CODEX-30 an uncommitted successor appended by a listener blocks catch-up", async () => {
  const received = vi.fn(() => appendFileSync(path, JSON.stringify(started)));
  const { path, scans } = watch(header, received);
  appendFileSync(path, `${JSON.stringify(ended)}\n`);
  await vi.advanceTimersByTimeAsync(250); // A listener appends after the scan observed EOF.
  await vi.advanceTimersByTimeAsync(250); // Valid JSON still needs its committing newline.
  expect(scans).toEqual([
    [false, false],
    [false, false],
  ]);
  received.mockImplementation(() => {});
  appendFileSync(path, "\n");
  await vi.advanceTimersByTimeAsync(250);
  expect(scans.at(-1)).toEqual([true, true]);
});

test.each([
  [header.replace("root", "foreign"), 0],
  ["{invalid}\n", 1],
  [` ${" ".repeat(256 * 1024)}\n`, 1],
])("C-CODEX-30 an unverified header holds startup (case %#)", async (prefix, drops) => {
  const { scans, turn, onDrop } = watch(`${prefix}${JSON.stringify(started)}\n`);
  expect(turn).toEqual({ state: "hold" });
  expect(onDrop).toHaveBeenCalledTimes(drops);
  await vi.advanceTimersByTimeAsync(250);
  expect(scans).toEqual([[false, false]]);
});

test("C-CODEX-20 a scan that spends its chunk budget cannot settle until the next poll", async () => {
  const { path, scans, deliver } = watch();
  const padding = `${" ".repeat(256 * 1024 - 1)}\n`;
  appendFileSync(path, `${padding.repeat(16)}${JSON.stringify(ended)}\n`);
  await vi.advanceTimersByTimeAsync(250);
  expect(scans).toEqual([[false, false]]);
  expect(deliver).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(250);
  expect(scans.at(-1)).toEqual([true, true]);
  expect(deliver).toHaveBeenCalledOnce();
});

test.each([
  "finish",
  "replace",
] as const)("C-CODEX-30 a listener that chooses to %s the rollout invalidates scan evidence", async (change) => {
  const deliver = vi.fn(() => {
    watcher.scan(); // A reentrant caller cannot publish an intermediate observation.
    if (change === "finish") watcher.finish();
    else {
      const replacement = join(tempDirForUnit(), "replacement.jsonl");
      writeFileSync(replacement, header, { mode: 0o600 });
      watcher.observe(replacement, "root");
    }
  });
  const { path, scans, watcher } = watch(header, deliver);
  appendFileSync(path, `${JSON.stringify(ended)}\n`);
  await vi.advanceTimersByTimeAsync(250);
  expect(scans).toEqual([[false, false]]);
  expect(deliver).toHaveBeenCalledOnce();
});

test("C-CODEX-30 an empty or unowned rollout supplies no catch-up proof", async () => {
  const empty = watch("");
  const unowned = watch();
  unowned.watcher.observe(unowned.path, "foreign");
  await vi.advanceTimersByTimeAsync(250);
  expect(empty.scans).toEqual([[false, false]]);
  expect(unowned.scans).toEqual([[false, false]]);
});
