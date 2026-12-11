/** The live Codex reader separates safe public records from current-session effects (§7A.4). */
import { appendFileSync, chmodSync, closeSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { openCodexRolloutCursor } from "../../src/codex/transcript/open-rollout.ts";
import { CodexRolloutHeader } from "../../src/codex/transcript/rollout-header.ts";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/watcher.ts";
import { tempDirForUnit } from "./helpers.ts";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});
const record = (type: string) => JSON.stringify({ type });
const header = (id: string) => JSON.stringify({ type: "session_meta", payload: { id } });

function watch() {
  const events: { item: unknown; replay: boolean; verified: boolean }[] = [];
  const errors: string[] = [];
  const path = join(tempDirForUnit(), "rollout.jsonl");
  const watcher = new CodexTranscriptWatcher(
    "local",
    ({ item }, replay, verified) => {
      events.push({ item, replay, verified });
    },
    { onReadError: ({ lastErrorCode }) => errors.push(lastErrorCode) },
  );
  onTestFinished(() => watcher.finish());
  return { watcher, events, errors, path };
}

test("the opened descriptor must still match the registered file at the moment of the read", async () => {
  const { watcher, events, errors, path } = watch();
  writeFileSync(path, `${header("native")}\n`);
  watcher.observe(path, "native");
  appendFileSync(path, `${record("forward")}\n`);
  const other = join(tempDirForUnit(), "rotated.jsonl");
  writeFileSync(other, `${header("native")}\n${record("rotated")}\n`);
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  // Simulate rotation just after the metadata check by returning a different safe descriptor.
  vi.mocked(openSync).withImplementation(
    (_path, flags) => fs.openSync(other, flags),
    () => watcher.scan(),
  );
  watcher.scan();
  watcher.finish();
  expect(events).toEqual([]);
  expect(errors).toEqual(["ESTALE"]);
});

test("a rejected file mode permanently stops both public and private reads at this cursor", () => {
  const { watcher, path, errors, events } = watch();
  writeFileSync(path, `${header("native")}\n`);
  watcher.observe(path, "native");
  chmodSync(path, 0o622);
  appendFileSync(path, `${record("withheld")}\n`);
  watcher.scan();
  chmodSync(path, 0o600);
  watcher.scan();
  expect(events).toEqual([]);
  expect(errors).toEqual(["ESTALE"]);
});

test("a missing rollout waits, verifies a later header, and never authorizes an EOF partial", () => {
  const { watcher, path, events, errors } = watch();
  watcher.observe(path, "native");
  watcher.scan();
  writeFileSync(path, header("native").slice(0, 8));
  watcher.scan();
  appendFileSync(path, `${header("native").slice(8)}\n${record("live")}\n${record("partial")}`);
  watcher.finish();
  expect(events.map((e) => [e.item, e.verified])).toEqual([
    [JSON.parse(header("native")), false],
    [{ type: "live" }, true],
    [{ type: "partial" }, false],
  ]);
  expect(errors).toEqual([]);
});

test("a same-path change of session and a rewritten header require current matching metadata", () => {
  const { watcher, path, events } = watch();
  writeFileSync(path, `${header("other1")}\n`);
  watcher.observe(path);
  appendFileSync(path, `${record("public")}\n`);
  watcher.scan();
  watcher.observe(path, "native");
  appendFileSync(path, `${record("foreign")}\n`);
  watcher.scan();
  const json = `${header("native")}\n${record("public")}\n${record("foreign")}\n`;
  writeFileSync(path, `${json}${record("current")}\n`);
  watcher.scan();
  writeFileSync(
    path,
    `${header("other1")}\n${record("public")}\n${record("foreign")}\n${record("current")}\n${record("last")}\n`,
  );
  watcher.scan();
  expect(events.map((e) => [e.item, e.verified])).toEqual([
    [{ type: "public" }, false],
    [{ type: "foreign" }, false],
    [{ type: "current" }, true],
    [{ type: "last" }, false],
  ]);
});

test("no rewind bytes including a later completed trailing line become authoritative", () => {
  const { watcher, path, events } = watch();
  writeFileSync(path, `${header("native")}\n${" ".repeat(1024)}\n`);
  watcher.observe(path, "native");
  writeFileSync(path, `${header("native")}\n${record("rewound")}\n${record("split").slice(0, 5)}`);
  watcher.scan();
  appendFileSync(path, `${record("split").slice(5)}\n${record("new")}\n`);
  watcher.scan();
  expect(events.map((e) => [e.item, e.replay, e.verified])).toEqual([
    [JSON.parse(header("native")), true, false],
    [{ type: "rewound" }, true, false],
    [{ type: "split" }, false, false],
    [{ type: "new" }, false, true],
  ]);
});

test("invalid and unsafe initial paths never supply public or private records", () => {
  const { watcher, path, events, errors } = watch();
  watcher.observe("relative.jsonl", "native");
  watcher.observe(`/${"a".repeat(4096)}`, "native");
  writeFileSync(path, `${header("native")}\n`);
  chmodSync(path, 0o622);
  watcher.observe(path, "native");
  appendFileSync(path, `${record("withheld")}\n`);
  watcher.scan();
  expect(errors).toEqual(["EINVAL", "EINVAL", "ESTALE"]);
  expect(events).toEqual([]);
});

test("absent and retired rollouts have no drainable backlog", () => {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  const { cursor } = openCodexRolloutCursor(path, "native");
  expect(cursor.remainingBytes()).toBe(0);
  writeFileSync(path, "data\n");
  chmodSync(path, 0o622);
  expect(() => cursor.remainingBytes()).toThrow(expect.objectContaining({ code: "ESTALE" }));
  chmodSync(path, 0o600);
  expect(cursor.readLiveChunk().text).toBe("");
  expect(cursor.remainingBytes()).toBe(0);
});

test("a shortened header cannot verify an earlier size snapshot", () => {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  writeFileSync(path, header("native"));
  const fd = openSync(path, "r");
  try {
    expect(new CodexRolloutHeader().matches(fd, 512, "native")).toBe(false);
  } finally {
    closeSync(fd);
  }
});

test("a suffix of a record already present at registration cannot authorize a parsed item", () => {
  const { watcher, path, events } = watch();
  writeFileSync(path, `${header("native")}\n{ "old":`);
  watcher.observe(path, "native");
  appendFileSync(path, `${record("suffix")}\n${record("forward")}\n`);
  watcher.scan();
  expect(events.map((e) => [e.item, e.verified])).toEqual([
    [{ type: "suffix" }, false],
    [{ type: "forward" }, true],
  ]);
});
