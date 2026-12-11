/** A split startup row supplies only status, once committed to the same verified file (§7A.4). */
import { appendFileSync, closeSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { CodexStartupTail, readCodexStartupPrefix } from "../../src/codex/transcript/fresh-turn.ts";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/watcher.ts";
import { tempDirForUnit } from "./helpers.ts";

function file(bytes: string) {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  writeFileSync(path, bytes, { mode: 0o600 });
  const fd = openSync(path, "r");
  onTestFinished(() => closeSync(fd));
  return { fd, path };
}

test("C-CODEX-30 a verified descriptor shorter than the observed prefix or split record fails closed", () => {
  const { fd } = file("\nabc");
  expect(() => readCodexStartupPrefix(fd, 5, "root")).toThrow(
    expect.objectContaining({ code: "ESTALE" }),
  );
  expect(() => new CodexStartupTail(1, Buffer.from("ab")).resolve(fd, 5, "\n", () => true)).toThrow(
    expect.objectContaining({ code: "ESTALE" }),
  );
});

test("C-CODEX-30 waits beyond the survey EOF and requires the original line boundary", () => {
  const { fd, path } = file("\nab");
  const tail = new CodexStartupTail(1, Buffer.from("ab"));
  const matches = vi.fn(() => true);
  expect(tail.resolve(fd, 2, "\n", matches)).toBeUndefined(); // Earlier provisional public row
  appendFileSync(path, "c");
  expect(tail.resolve(fd, 4, "c", matches)).toBeUndefined(); // No new newline yet
  expect(tail.resolve(fd, 4, "\nc", matches)).toBeUndefined(); // Chunk included earlier public newline
  writeFileSync(path, " ab\n");
  expect(tail.resolve(fd, 4, "\n", matches)).toBeNull();
  writeFileSync(path, "\n\nb\n");
  expect(tail.resolve(fd, 4, "\n", matches)).toBeNull(); // Row now ended before startup EOF
  expect(matches).not.toHaveBeenCalled();
});

test("C-CODEX-30 drops a split record exceeding the private prefix budget", () => {
  const { fd } = file(`\n${"a".repeat(1024 * 1024)}\n`);
  expect(
    new CodexStartupTail(1, Buffer.from("a")).resolve(fd, 1024 * 1024 + 2, "\n", () => true),
  ).toBeNull();
});

test("C-CODEX-30 provisional startup on a newly shortened descriptor cannot authorize its replay", () => {
  const header = '{"type":"session_meta","payload":{"id":"root"}}\n';
  const start = '{"type":"event_msg","payload":{"type":"task_started","turn_id":"current"}}\n';
  const { path } = file(header + start + " ".repeat(150));
  const deliver = vi.fn();
  const watcher = new CodexTranscriptWatcher("local", deliver);
  onTestFinished(() => watcher.finish());
  watcher.observe(path, "root");
  writeFileSync(path, header + start);
  expect(watcher.observe(path, "root", true)).toEqual({ state: "hold" });
  watcher.scan();
  expect(
    deliver.mock.calls.map(([event, replay, verified]) => [event.item, replay, verified]),
  ).toEqual([
    [JSON.parse(header), true, false],
    [JSON.parse(start), true, false],
  ]);
});

test("C-CODEX-30 startup catch-up waits for delivery to finish and ends with the watcher", () => {
  const header = '{"type":"session_meta","payload":{"id":"root"}}\n';
  const { path } = file(header);
  const caughtUpDuringDelivery: boolean[] = [];
  const watcher = new CodexTranscriptWatcher("local", () => {
    caughtUpDuringDelivery.push(watcher.startupCaughtUp());
    watcher.scan();
  });
  onTestFinished(() => watcher.finish());

  expect(watcher.startupCaughtUp()).toBe(false);
  watcher.observe(path, "root", true);
  appendFileSync(path, '{"type":"event_msg","payload":{"type":"task_started","turn_id":"root"}}\n');
  expect(watcher.startupCaughtUp()).toBe(false);
  watcher.scan();
  expect(caughtUpDuringDelivery).toEqual([false]);
  expect(watcher.startupCaughtUp()).toBe(true);

  watcher.finish();
  expect(watcher.startupCaughtUp()).toBe(false);
});
