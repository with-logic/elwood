/** A fresh startup may read only bounded, private turn evidence from the pinned rollout (§7A.3). */
import { appendFileSync, chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { seedCodexResumeCursor } from "../../src/codex/transcript/resume-cursor.ts";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/watcher.ts";
import { tempDirForUnit } from "./helpers.ts";

const meta = '{"type":"session_meta","payload":{"id":"root"}}\n';
const row = (type: string, id = "one", extra = {}) =>
  `${JSON.stringify({ type: "event_msg", payload: { type, turn_id: id, ...extra } })}\n`;
function setup(prefix?: string) {
  const path = join(tempDirForUnit(), "r.jsonl");
  if (prefix !== undefined) writeFileSync(path, prefix, { mode: 0o600 });
  const deliver = vi.fn();
  const onReadError = vi.fn();
  const onDrop = vi.fn();
  const watcher = new CodexTranscriptWatcher("local", deliver, { onReadError, onDrop });
  onTestFinished(() => watcher.finish());
  const split = vi.fn();
  const observe = () => watcher.observe(path, "root", true, split);
  return { watcher, observe, deliver, onReadError, onDrop, path, split };
}

test.each([
  [meta, { state: "clear" }],
  [meta + row("task_complete"), { state: "clear" }],
  [meta + row("task_started") + row("task_complete", "stale"), { state: "open", turnId: "one" }],
  [meta + row("task_started") + row("turn_aborted"), { state: "ended", turnId: "one" }],
  [meta + row("task_started") + row("task_complete"), { state: "ended", turnId: "one" }],
  ["", { state: "hold" }],
  [meta.slice(0, -1), { state: "hold" }],
  [meta.replace("root", "other"), { state: "hold" }],
  [`${meta}{`, { state: "hold" }],
  [`${meta}secret invalid\n`, { state: "hold" }],
  [meta + "x".repeat(1024 * 1024), { state: "hold" }],
  [undefined, undefined],
] as const)("C-CODEX-30 reads private startup state %#", (prefix, expected) => {
  const { observe, deliver, watcher } = setup(prefix);
  expect(observe()).toEqual(expected);
  watcher.finish();
  expect(deliver).not.toHaveBeenCalled();
});

test("C-CODEX-30 holds an open turn across an incomplete matching end until it commits", () => {
  const partial = row("turn_aborted").slice(0, -4);
  const { observe, watcher, path, deliver, split } = setup(meta + row("task_started") + partial);
  expect(observe()).toEqual({ state: "open", turnId: "one" });
  watcher.scan();
  expect(deliver).not.toHaveBeenCalled();
  appendFileSync(path, row("turn_aborted").slice(-4));
  watcher.scan();
  expect(deliver).not.toHaveBeenCalled();
  expect(split.mock.calls).toEqual([[{ type: "turn_aborted", turnId: "one" }]]);
});

test("C-CODEX-30 does not read startup history from a saved resume or an unsafe descriptor", () => {
  const { watcher, path, observe, onReadError } = setup(meta + row("task_started"));
  watcher.seedResume(seedCodexResumeCursor(path, "root"));
  expect(observe()).toBeUndefined();
  watcher.startSeededResume();
  expect(observe()).toBeUndefined();
  const unsafe = setup(meta + row("task_started"));
  chmodSync(unsafe.path, 0o666);
  expect(unsafe.observe()).toEqual({ state: "hold" });
  expect(unsafe.onReadError).toHaveBeenCalledOnce();
  expect(onReadError).not.toHaveBeenCalled();
});

test("C-CODEX-30 recovers a provisionally observed open turn without republishing its history", () => {
  const { watcher, path, observe, deliver } = setup(meta);
  watcher.observe(path);
  appendFileSync(path, row("task_started"));
  watcher.scan();
  expect(observe()).toEqual({ state: "open", turnId: "one" });
  expect(observe()).toBeUndefined();
  expect(deliver.mock.calls.map(([, replay, verified]) => [replay, verified])).toEqual([
    [false, false],
  ]);
});

test("C-CODEX-30 ignores speculative, nested, and malformed boundaries", () => {
  const { observe } = setup(
    meta +
      "null\n{}\n" +
      '{"type":"event_msg"}\n' +
      row("other") +
      row("task_started", "") +
      row("task_started", "child", { root_turn_id: "parent" }) +
      row("task_started", "child", { turn_attribution: { parent_turn_id: "parent" } }) +
      row("task_started", "parent", {
        root_turn_id: "parent",
        turn_attribution: { parent_turn_id: null },
      }),
  );
  expect(observe()).toEqual({ state: "open", turnId: "parent" });
});

test.each([
  { prefix: "private malformed\n", cause: "unparseable" },
  { prefix: "z".repeat(1024 * 1024), cause: "unread_backlog" },
])("C-CODEX-30 reports one content-free $cause observation", ({ prefix, cause }) => {
  const { observe, onDrop, path } = setup(meta + prefix);
  expect(observe()).toEqual({ state: "hold" });
  expect(observe()).toBeUndefined();
  expect(onDrop.mock.calls).toEqual([[{ path, cause, elwoodSessionId: "local" }]]);
});

test("C-CODEX-30 a provisional rewind stays public-only at startup", () => {
  const { watcher, path, observe } = setup(meta + row("task_started") + " ".repeat(100));
  watcher.observe(path);
  writeFileSync(path, meta + row("task_started"));
  watcher.scan();
  expect(observe()).toEqual({ state: "hold" });
});

test("C-CODEX-30 a missing provisional path is ordinary absence while a revoked file holds", () => {
  const absent = setup();
  absent.watcher.observe(absent.path);
  expect(absent.observe()).toBeUndefined();
  const unsafe = setup(meta);
  unsafe.watcher.observe(unsafe.path);
  chmodSync(unsafe.path, 0o666);
  expect(unsafe.observe()).toEqual({ state: "hold" });
  expect(unsafe.onReadError.mock.calls).toEqual([
    [{ path: unsafe.path, elwoodSessionId: "local", lastErrorCode: "ESTALE" }],
  ]);
});

test("C-CODEX-30 revoked header and unrelated split records cannot establish private status", () => {
  for (const type of ["task_started", "some_other_record", "bad-json"]) {
    const original = type === "bad-json" ? "invalid\n" : row(type);
    const { observe, watcher, path, split, deliver } = setup(meta + original.slice(0, -2));
    expect(observe()).toEqual({ state: "hold" });
    if (type === "task_started") writeFileSync(path, meta.replace("root", "fake") + original);
    else appendFileSync(path, original.slice(-2));
    watcher.scan();
    expect(split).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  }
});

test("C-CODEX-30 replacing an observed partial row in place cannot supply a startup boundary", () => {
  const original = meta + row("task_started", "one").slice(0, -2);
  const { path, watcher, observe, split } = setup(original);
  expect(observe()).toEqual({ state: "hold" });
  writeFileSync(path, `${original.replace("one", "two")}}\n`, { flag: "r+" });
  watcher.scan();
  expect(split).not.toHaveBeenCalled();
});

test("C-CODEX-30 an observed truncation invalidates a provisional tail even if its bytes reappear", () => {
  const { path, watcher, observe, split } = setup(meta);
  watcher.observe(path);
  const partial = row("task_started").slice(0, -2);
  appendFileSync(path, partial);
  expect(observe()).toEqual({ state: "hold" });
  writeFileSync(path, meta);
  watcher.scan();
  appendFileSync(path, `${partial}}\n`);
  watcher.scan();
  expect(split).not.toHaveBeenCalled();
});

test("C-CODEX-30 a malformed startup row reports one drop when its appended suffix is valid JSON", () => {
  const { watcher, path, observe, split, onDrop } = setup(`${meta}invalid-`);
  expect(observe()).toEqual({ state: "hold" });
  appendFileSync(path, "null\n");
  watcher.scan();
  expect(split).not.toHaveBeenCalled();
  expect(onDrop.mock.calls).toEqual([[{ path, cause: "unparseable", elwoodSessionId: "local" }]]);
});
