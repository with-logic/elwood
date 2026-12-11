/** Incomplete Claude transcript scans cannot grant physical write authority (C-CLAUDE-31). */
import { renameSync, unlinkSync, writeFileSync } from "node:fs";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { createTranscriptWatcher } from "../../src/claude/session/transcript.ts";
import {
  resetByteReaderForTests,
  setByteReaderForTests,
} from "../../src/claude/transcript/cursor.ts";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import {
  pasteNudgeDelayMs,
  pasteSettleDelayMs,
  writeQueuedInput,
} from "../../src/core/input/index.ts";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import {
  activityEmitterWithListener,
  assistant,
  eisdirError,
  tmpFile,
  writeRecords,
} from "./claude-transcript-helpers.ts";

afterEach(() => {
  resetByteReaderForTests();
  vi.useRealTimers();
});

function writeScanFixture(listener?: Parameters<typeof activityEmitterWithListener>[0]) {
  const warnings: ElwoodWarningEvent[] = [];
  const { watcher } = createTranscriptWatcher("s1", activityEmitterWithListener(listener), () => ({
    emitWarnings: (batch) => warnings.push(...batch),
  }));
  onTestFinished(() => watcher.stop());
  const path = tmpFile();
  watcher.observe(path);
  return { watcher, path, warnings, scan: () => watcher.scanForWrite(path) };
}

test("C-CLAUDE-31 only an observed main path can attest EOF", () => {
  const { watcher, scan } = writeScanFixture();
  const subagent = tmpFile();
  expect(watcher.scanForWrite(subagent)).toBe("failed");
  watcher.observe(subagent, false, undefined, true);
  expect(watcher.scanForWrite(subagent)).toBe("failed");
  expect(scan()).toBe("complete"); // the registered main file has yet to be created
});

test("C-CLAUDE-31 a removed main file fails snapshot capture with a read diagnostic", () => {
  const path = tmpFile();
  writeRecords(path);
  const onReadError = vi.fn();
  const watcher = new ClaudeTranscriptWatcher("s1", () => {}, { onReadError });
  onTestFinished(() => watcher.stop());
  watcher.observe(path);
  unlinkSync(path);
  expect(watcher.scanForWrite(path)).toBe("failed");
  expect(onReadError).toHaveBeenCalledWith(expect.objectContaining({ lastErrorCode: "ENOENT" }));
});

test("C-CLAUDE-31 a chunk budget or unread UTF-8 tail withholds write authority", () => {
  const { scan, path } = writeScanFixture();
  const row = { type: "file-history-snapshot", payload: "x".repeat(256 * 1024) };
  writeRecords(path, ...Array.from({ length: 17 }, () => row));
  expect(scan()).toBe("backlog");
  expect(scan()).toBe("complete");

  writeFileSync(path, Buffer.from([0xc3]), { flag: "a" });
  expect(scan()).toBe("backlog");
  writeFileSync(path, Buffer.from([0xa9, 0x0a]), { flag: "a" });
  expect(scan()).toBe("complete");
});

test("C-CLAUDE-31 bytes appended by a delivery listener require another scan", () => {
  const fixture = writeScanFixture(() => append.mock.calls.length === 0 && append());
  const first = assistant("first");
  const append = vi.fn(() => writeRecords(fixture.path, first, assistant("successor")));
  writeRecords(fixture.path, first);
  expect(fixture.scan()).toBe("backlog");
  expect(fixture.scan()).toBe("complete");
});

test("C-CLAUDE-31 a removal during delivery invalidates the final EOF check", () => {
  const fixture = writeScanFixture(() => unlinkSync(fixture.path));
  writeRecords(fixture.path, assistant("committed"));
  expect(fixture.scan()).toBe("failed");
  expect(fixture.warnings).toContainEqual(
    expect.objectContaining({ code: "transcript_read_error", lastErrorCode: "ENOENT" }),
  );
});

test("C-CLAUDE-31 replacing a registered transcript at the same size cannot attest EOF", () => {
  const path = tmpFile();
  const replacement = tmpFile();
  writeRecords(path, assistant("first"));
  const watcher = new ClaudeTranscriptWatcher("s1", vi.fn());
  onTestFinished(() => watcher.stop());
  watcher.observe(path);
  writeRecords(replacement, assistant("other"));
  renameSync(replacement, path);
  expect(watcher.scanForWrite(path)).toBe("failed");
});

test("C-CLAUDE-31 replacing the file during delivery invalidates the final EOF check", () => {
  const replacement = tmpFile();
  const fixture = writeScanFixture(() => renameSync(replacement, fixture.path));
  writeRecords(fixture.path, assistant("first"));
  writeRecords(replacement, assistant("other"));
  expect(fixture.scan()).toBe("failed");
});

test("C-CLAUDE-31 a chunk opened after file replacement cannot publish ownership or attest EOF", () => {
  const replacement = tmpFile();
  const deliver = vi.fn(() => renameSync(replacement, fixture.path));
  const fixture = writeScanFixture(deliver);
  const noise = { type: "file-history-snapshot", payload: "x".repeat(256 * 1024) };
  writeRecords(fixture.path, assistant("first"), noise, assistant("final"));
  writeRecords(replacement, assistant("other"), noise, assistant("later"));
  expect(fixture.scan()).toBe("failed");
  expect(deliver).toHaveBeenCalledOnce();
  expect(fixture.scan()).toBe("failed");
});

test("C-CLAUDE-31 a watcher stopped during delivery cannot attest EOF", () => {
  const fixture = writeScanFixture(() => fixture.watcher.finish());
  writeRecords(fixture.path, assistant("committed"), {
    type: "file-history-snapshot",
    payload: "x".repeat(256 * 1024),
  });
  expect(fixture.scan()).toBe("failed");
  expect(fixture.scan()).toBe("failed");
});

test("C-CLAUDE-31 a read failure between paste and Enter withholds Enter until a clean scan", async () => {
  const { scan, path, warnings } = writeScanFixture();
  vi.useFakeTimers();
  const paste = "\x1b[200~held\x1b[201~";
  const sendInput = vi.fn().mockImplementationOnce(() => {
    writeRecords(path, assistant("committed while staging"));
    setByteReaderForTests(() => {
      throw eisdirError();
    });
  });
  const send = writeQueuedInput(
    { sendInput },
    "held",
    "pasted_input",
    { prepareStaged: () => () => false },
    undefined,
    undefined,
    undefined,
    undefined,
    () => scan() === "complete",
  );
  void send.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
  expect(sendInput.mock.calls).toEqual([[paste]]);
  expect(warnings).toContainEqual(expect.objectContaining({ code: "transcript_read_error" }));
  resetByteReaderForTests();
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
  expect(sendInput.mock.calls).toEqual([[paste], ["\r"]]);
  await send;
});

test("C-CLAUDE-31 a throwing transcript listener retires recovery and emits a content-free warning", async () => {
  const { scan, path, warnings } = writeScanFixture(() => {
    throw new Error("private transcript contents");
  });
  vi.useFakeTimers();
  const sendInput = vi.fn();
  const send = writeQueuedInput(
    { sendInput },
    "held",
    "pasted_input",
    { prepareStaged: () => () => true },
    undefined,
    undefined,
    undefined,
    undefined,
    () => scan() === "complete",
  );
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
  await send;
  writeRecords(path, assistant("committed after Enter"));
  await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs * 4);
  expect(sendInput.mock.calls).toEqual([["\x1b[200~held\x1b[201~"], ["\r"]]);
  expect(warnings.filter((warning) => warning.code === "transcript_poll_stopped")).toEqual([
    expect.objectContaining({ phase: "write_boundary" }),
  ]);
  expect(JSON.stringify(warnings)).not.toContain("private transcript contents");
  expect(scan()).toBe("failed");
});
