/** Recover and deliver current Codex rollout boundaries once, separately from public activity (C-CODEX-30). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { createCodexTranscriptWatcher } from "../../src/codex/session/transcript.ts";
import type { CodexEventMap } from "../../src/codex/session/types.ts";
import { observeCodexHookTranscript } from "../../src/codex/transcript/hook.ts";
import type { CodexRolloutBoundary } from "../../src/codex/transcript/turn-end.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";
import { tempDirForUnit } from "./helpers.ts";

const session = "native";
const header = { type: "session_meta", payload: { id: session } };
const record = (type: string, turn_id: unknown = "first", extra = {}) => ({
  type: "event_msg",
  payload: { type, turn_id, ...extra },
});
const lines = (...items: unknown[]) => items.map((item) => `${JSON.stringify(item)}\n`).join("");

function observe(prefix: string, nativeSessionId?: string, recoverOpenTurn = true) {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  writeFileSync(path, prefix);
  const boundaries: CodexRolloutBoundary[] = [];
  const raw: unknown[] = [];
  const emitter = new TypedEmitter<CodexEventMap>();
  const { watcher } = createCodexTranscriptWatcher(
    "local",
    emitter,
    () => undefined,
    (boundary) => boundaries.push(boundary),
  );
  const records: { path: string; item: unknown }[] = [];
  emitter.on("codex:transcript", ({ path, item }) => {
    raw.push(item);
    records.push({ path, item });
  });
  onTestFinished(() => watcher.finish());
  watcher.observe(path, nativeSessionId, recoverOpenTurn);
  return { path, raw, records, boundaries, watcher };
}

test("C-CODEX-30 recovers the hook's live first start privately and commits its next partial record once", () => {
  const start = record("task_started");
  const end = record("turn_aborted");
  const partial = JSON.stringify(end);
  const { path, raw, boundaries, watcher } = observe(
    lines(header, start) + partial.slice(0, 12),
    session,
  );
  expect(raw).toEqual([]);
  expect(boundaries).toEqual([{ type: "task_started", turnId: "first" }]);
  watcher.observe(path, session);
  appendFileSync(path, `${partial.slice(12)}\n`);
  watcher.scan();
  expect(raw).toEqual([end]);
  expect(boundaries).toEqual([
    { type: "task_started", turnId: "first" },
    { type: "turn_aborted", turnId: "first" },
  ]);
});

test("C-CODEX-30 does not recover an open turn from a foreign, unverified, or completed prefix", () => {
  const prefix = lines(header, record("task_started"));
  for (const [initial, fresh] of [
    [prefix, undefined],
    [prefix, "foreign"],
    [prefix + lines(record("task_complete")), session],
    [lines(header, record("task_complete")), session],
    [lines(null), session],
    [lines(record("task_started")), session],
    [`bad header\n${prefix}`, session],
    [prefix + " ".repeat(1024 * 1024), session],
    ["", session],
  ] as const) {
    const { boundaries, raw } = observe(initial, fresh);
    expect(boundaries).toEqual([]);
    expect(raw).toEqual([]);
  }
});

test("C-CODEX-30 rewind, malformed, and child boundaries never drive the main session", () => {
  const { path, boundaries, watcher } = observe(
    lines(header, record("task_started")) + " ".repeat(8192),
    session,
    false,
  );
  writeFileSync(path, lines(header, record("task_complete")));
  watcher.scan();
  appendFileSync(
    path,
    lines(
      null,
      { type: "event_msg" },
      { type: "response_item", payload: { type: "task_started", turn_id: "wrong" } },
      record("not-a-boundary"),
      record("task_started", ""),
      record("task_started", 7),
      record("task_started", "child", { root_turn_id: "other" }),
      record("task_complete", "child", { turn_attribution: { parent_turn_id: "parent" } }),
      record("task_started", "second", {
        root_turn_id: "second",
        turn_attribution: { parent_turn_id: null },
      }),
      record("task_complete", "second"),
    ),
  );
  watcher.scan();
  expect(boundaries).toEqual([
    { type: "task_started", turnId: "second" },
    { type: "task_complete", turnId: "second" },
  ]);
});

test("C-CODEX-30 only a hook from the established native session may redirect the watcher", () => {
  const { watcher, records, path } = observe("", session);
  const foreign = join(tempDirForUnit(), "other.jsonl");
  writeFileSync(foreign, "");
  const hook = {
    hook_event_name: "UserPromptSubmit",
    prompt: "",
    turn_id: "id",
    cwd: "/",
    transcript_path: foreign,
    session_id: "child",
  } as const;
  observeCodexHookTranscript(watcher, hook, undefined);
  observeCodexHookTranscript(watcher, hook, session);
  observeCodexHookTranscript(watcher, { ...hook, session_id: "" }, session);
  observeCodexHookTranscript(watcher, { ...hook, transcript_path: null }, session);
  appendFileSync(path, lines(record("task_started")));
  watcher.scan();
  expect(records).toEqual([{ path, item: record("task_started") }]);
  observeCodexHookTranscript(watcher, { ...hook, session_id: session }, session);
  appendFileSync(foreign, lines(record("turn_aborted")));
  watcher.scan();
  expect(records).toEqual([
    { path, item: record("task_started") },
    { path: foreign, item: record("turn_aborted") },
  ]);
});

test("C-CODEX-30 the first hook exposes activity before SessionStart authenticates lifecycle evidence", () => {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  writeFileSync(path, lines(header));
  const raw: unknown[] = [];
  const boundaries: CodexRolloutBoundary[] = [];
  const emitter = new TypedEmitter<CodexEventMap>();
  emitter.on("codex:transcript", ({ item }) => raw.push(item));
  const { watcher } = createCodexTranscriptWatcher(
    "local",
    emitter,
    () => undefined,
    (boundary) => boundaries.push(boundary),
  );
  onTestFinished(() => watcher.finish());
  const hook = { session_id: session, transcript_path: path, cwd: "/" };
  observeCodexHookTranscript(
    watcher,
    { ...hook, hook_event_name: "Stop", turn_id: "previous", stop_hook_active: false },
    undefined,
  );
  const first = record("task_started");
  appendFileSync(path, lines(first));
  watcher.scan();
  expect(raw).toEqual([first]);
  expect(boundaries).toEqual([]);
  observeCodexHookTranscript(
    watcher,
    { ...hook, hook_event_name: "SessionStart", source: "startup" },
    undefined,
  );
  expect(raw).toEqual([first]);
  expect(boundaries).toEqual([{ type: "task_started", turnId: "first" }]);
  const end = record("turn_aborted");
  appendFileSync(path, lines(end));
  watcher.scan();
  expect(raw).toEqual([first, end]);
  expect(boundaries.at(-1)).toEqual({ type: "turn_aborted", turnId: "first" });
});
