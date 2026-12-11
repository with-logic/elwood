/** Only forward reads of the verified main file provide turn evidence (PRD §5.4). */
import { appendFileSync, copyFileSync, renameSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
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

test.each([
  "forward",
  "replayed prefix",
  "replaced file",
  "replaced file with undecodable tail",
] as const)("C-CLAUDE-15 terminal drain checks the provenance of an unterminated %s row", (source) => {
  const main = tmpFile();
  writeRecords(main, assistant("old".repeat(100)));
  const { watcher, activity, observed } = recordingWatcher();
  try {
    watcher.observe(main);
    if (source === "replayed prefix") writeFileSync(main, JSON.stringify(row("last")));
    else appendFileSync(main, JSON.stringify(row("last")));
    watcher.scan();
    if (source.startsWith("replaced file")) {
      const replacement = tmpFile();
      copyFileSync(main, replacement);
      renameSync(replacement, main);
    }
    appendFileSync(
      main,
      source === "replaced file with undecodable tail" ? Buffer.from([0xe2]) : " ",
    );
    watcher.finish();
    expect(observed).toEqual(source === "forward" ? ["last"] : []);
    expect(activity).toEqual(["last"]);
  } finally {
    watcher.finish();
  }
});

function recordingWatcher() {
  const observed: (string | undefined)[] = [];
  const activity: (string | undefined)[] = [];
  const watcher = new ClaudeTranscriptWatcher("s", ({ turnId }) => activity.push(turnId), {
    onLiveRecord: (_item, turnId) => observed.push(turnId),
  });
  return { watcher, activity, observed };
}
