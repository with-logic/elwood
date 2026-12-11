/** Only forward reads of the verified main file provide turn evidence (PRD §5.4). */
import { appendFileSync, copyFileSync, renameSync, writeFileSync } from "node:fs";
import { expect, onTestFinished, test, vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import { assistant, nativeUser, tmpFile, writeRecords } from "./claude-transcript-helpers.ts";

const row = (id: string) => ({ ...assistant(id), promptId: id, uuid: id });

test("C-CLAUDE-15 backfill, subagent and rewind rows with native IDs only publish activity", () => {
  const main = tmpFile();
  const subagent = tmpFile();
  writeRecords(main, nativeUser("prior", "old prompt"), row("history"));
  writeRecords(subagent);
  const order: string[] = [];
  const watcher = new ClaudeTranscriptWatcher(
    "s",
    ({ turnId }) => order.push(`activity ${turnId}`),
    { onLiveRecord: (_item, turnId) => order.push(`observed ${turnId}`) },
  );
  try {
    watcher.observe(main, true);
    watcher.observe(subagent, false, undefined, true);
    writeRecords(subagent, row("child"));
    watcher.scan();
    writeRecords(main, row("rewind"));
    watcher.scan();
    appendFileSync(main, `${JSON.stringify(row("live"))}\n`);
    watcher.scan();
    expect(order).toEqual([
      "activity history",
      "activity child",
      "activity rewind",
      "observed live",
      "activity live",
    ]);
  } finally {
    watcher.finish();
  }
});

test("C-CLAUDE-15 a forward main record without a turn ID is observed before its activity", () => {
  const main = tmpFile();
  const record = assistant("uncorrelated reply");
  const onLiveRecord = vi.fn();
  const activity = vi.fn();
  const watcher = new ClaudeTranscriptWatcher("s", activity, { onLiveRecord });
  onTestFinished(() => watcher.finish());
  writeRecords(main);
  watcher.observe(main);
  writeRecords(main, record);
  watcher.scan();
  expect(onLiveRecord.mock.calls).toStrictEqual([[record, undefined]]);
  expect(activity).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ item: record }));
  expect(onLiveRecord).toHaveBeenCalledBefore(activity);
});

test("C-CLAUDE-15 a forward newline cannot make a rewound partial live", () => {
  const main = tmpFile();
  writeRecords(main, assistant("old".repeat(100)));
  const { watcher, activity, observed } = recordingWatcher();
  try {
    watcher.observe(main);
    writeFileSync(main, JSON.stringify(row("replayed")));
    watcher.scan();
    appendFileSync(main, " ");
    watcher.scan();
    appendFileSync(main, `\n${JSON.stringify(row("fresh"))}\n`);
    watcher.scan();
    expect(activity).toEqual(["replayed", "fresh"]);
    expect(observed).toEqual(["fresh"]);
  } finally {
    watcher.finish();
  }
});

function watchUnterminatedRow(writeRow: (path: string, content: string) => void) {
  const main = tmpFile();
  writeRecords(main, assistant("old".repeat(100)));
  const recording = recordingWatcher();
  onTestFinished(() => recording.watcher.finish());
  recording.watcher.observe(main);
  writeRow(main, JSON.stringify(row("last")));
  recording.watcher.scan();
  return { main, ...recording };
}

function replaceFile(main: string) {
  const replacement = tmpFile();
  copyFileSync(main, replacement);
  renameSync(replacement, main);
}

test("C-CLAUDE-15 terminal drain observes an unterminated forward row", () => {
  const { main, watcher, activity, observed } = watchUnterminatedRow(appendFileSync);
  appendFileSync(main, " ");
  watcher.finish();
  expect(observed).toEqual(["last"]);
  expect(activity).toEqual(["last"]);
});

test("C-CLAUDE-15 terminal drain skips observation for a replayed prefix", () => {
  const { main, watcher, activity, observed } = watchUnterminatedRow(writeFileSync);
  appendFileSync(main, " ");
  watcher.finish();
  expect(observed).toEqual([]);
  expect(activity).toEqual(["last"]);
});

test("C-CLAUDE-15 terminal drain skips observation after file replacement", () => {
  const { main, watcher, activity, observed } = watchUnterminatedRow(appendFileSync);
  replaceFile(main);
  appendFileSync(main, " ");
  watcher.finish();
  expect(observed).toEqual([]);
  expect(activity).toEqual(["last"]);
});

test("C-CLAUDE-15 terminal drain skips observation for a replaced file with an undecodable tail", () => {
  const { main, watcher, activity, observed } = watchUnterminatedRow(appendFileSync);
  replaceFile(main);
  appendFileSync(main, Buffer.from([0xe2]));
  watcher.finish();
  expect(observed).toEqual([]);
  expect(activity).toEqual(["last"]);
});

function recordingWatcher() {
  const observed: (string | undefined)[] = [];
  const activity: (string | undefined)[] = [];
  const watcher = new ClaudeTranscriptWatcher("s", ({ turnId }) => activity.push(turnId), {
    onLiveRecord: (_item, turnId) => observed.push(turnId),
  });
  return { watcher, activity, observed };
}
