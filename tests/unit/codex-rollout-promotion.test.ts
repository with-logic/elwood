/** Same-file native promotion preserves public delivery and the registered file identity (§7A.4). */
import { appendFileSync, openSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/watcher.ts";
import { tempDirForUnit } from "./helpers.ts";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});
const header = JSON.stringify({ type: "session_meta", payload: { id: "native" } });
const line = (type: string) => JSON.stringify({ type });

function setup() {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  writeFileSync(path, `${header}\n`);
  const records: [unknown, boolean][] = [];
  const errors: string[] = [];
  const watcher = new CodexTranscriptWatcher(
    "local",
    ({ item }, _replay, verified) => records.push([item, verified]),
    { onReadError: ({ lastErrorCode }) => errors.push(lastErrorCode) },
  );
  watcher.observe(path);
  onTestFinished(() => watcher.finish());
  return { path, records, errors, watcher };
}

test.each([
  true,
  false,
])("promotion preserves unread records and excludes the line crossing its boundary (partial %s)", (partial) => {
  const { path, records, watcher } = setup();
  const crossing = line("crossing");
  appendFileSync(path, `${line("before")}\n${partial ? crossing.slice(0, 8) : ""}`);
  watcher.observe(path, "native");
  appendFileSync(path, `${partial ? crossing.slice(8) : crossing}\n${line("after")}\n`);
  watcher.scan();
  expect(records).toEqual([
    [{ type: "before" }, false],
    [{ type: "crossing" }, !partial],
    [{ type: "after" }, true],
  ]);
});

test("promotion preserves a previously buffered partial", () => {
  const { path, records, watcher } = setup();
  appendFileSync(path, line("split").slice(0, 5));
  watcher.scan();
  watcher.observe(path, "native");
  appendFileSync(path, `${line("split").slice(5)}\n${line("new")}\n`);
  watcher.scan();
  expect(records).toEqual([
    [{ type: "split" }, false],
    [{ type: "new" }, true],
  ]);
});

test.each([
  "during promotion",
  "after retirement",
])("same-path attachment preserves pinned identity %s", (stage) => {
  const { path, records, errors, watcher } = setup();
  renameSync(path, `${path}.original`);
  writeFileSync(path, `${header}\n`);
  if (stage === "after retirement") watcher.scan();
  watcher.observe(path, "native");
  appendFileSync(path, `${line("withheld")}\n`);
  watcher.observe(path, "other");
  watcher.scan();
  expect(records).toEqual([]);
  expect(errors).toEqual(["ESTALE"]);
});

test("an incompatible native session ID cannot re-enable private reads", () => {
  const { path, records, watcher } = setup();
  watcher.observe(path, "native");
  watcher.observe(path, "different");
  watcher.observe(path, "native");
  appendFileSync(path, `${line("observed")}\n`);
  watcher.scan();
  expect(records).toEqual([[{ type: "observed" }, false]]);
});

test("a descriptor shortened after poll sizing retires its buffered record before regrowth", async () => {
  const { path, records, errors, watcher } = setup();
  watcher.observe(path, "native");
  const split = line("split");
  appendFileSync(path, split.slice(0, 8));
  watcher.scan();
  appendFileSync(path, `${split.slice(8)}\n`);
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  vi.mocked(openSync).mockImplementationOnce((file, flags) => {
    fs.truncateSync(path, Buffer.byteLength(header) + 1);
    return fs.openSync(file, flags);
  });
  watcher.scan();
  appendFileSync(path, `${split}\n${line("new")}\n`);
  watcher.finish();
  expect(records).toEqual([]);
  expect(errors).toEqual(["ESTALE"]);
});

test("promotion inside a UTF-8 character keeps its line public until the newline arrives", () => {
  const { path, records, watcher } = setup();
  const text = Buffer.from(line("café"));
  const split = text.indexOf(Buffer.from("é")) + 1;
  appendFileSync(path, text.subarray(0, split));
  watcher.observe(path, "native");
  watcher.scan();
  appendFileSync(path, text.subarray(split));
  appendFileSync(path, `\n${line("new")}\n`);
  watcher.scan();
  expect(records).toEqual([
    [{ type: "café" }, false],
    [{ type: "new" }, true],
  ]);
});
