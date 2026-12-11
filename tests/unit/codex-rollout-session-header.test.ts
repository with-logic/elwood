/** Hook-discovered rollouts must identify the native session before supplying turn boundaries (§7A.3). */
import { appendFileSync, closeSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { observeCodexHookTranscript } from "../../src/codex/transcript/hook.ts";
import { seedCodexResumeCursor } from "../../src/codex/transcript/resume-cursor.ts";
import { readCodexRolloutHeader } from "../../src/codex/transcript/session-header.ts";
import type { CodexRolloutBoundary } from "../../src/codex/transcript/turn-end.ts";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/watcher.ts";
import { tempDirForUnit } from "./helpers.ts";

const owner = "native";
const header = (id: string) => JSON.stringify({ type: "session_meta", payload: { id } });
const record = (type: string, turn_id: string) => ({
  type: "event_msg",
  payload: { type, turn_id },
});
const start = record("task_started", "current");
const end = record("task_complete", "current");
const lines = (...records: unknown[]) =>
  records.map((item) => `${JSON.stringify(item)}\n`).join("");

function watch() {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  const raw: unknown[] = [];
  const boundaries: CodexRolloutBoundary[] = [];
  const drops: string[] = [];
  const watcher = new CodexTranscriptWatcher(
    "local",
    (event) => raw.push(event.item),
    {
      onDrop: (notice) => drops.push(notice.cause),
    },
    (boundary) => boundaries.push(boundary),
  );
  onTestFinished(() => watcher.finish());
  const attach = () =>
    observeCodexHookTranscript(
      watcher,
      {
        cwd: "/",
        session_id: owner,
        transcript_path: path,
        hook_event_name: "UserPromptSubmit",
        turn_id: "current",
        prompt: "",
      },
      owner,
    );
  return { watcher, path, attach, raw, drops, boundaries };
}

test.each([
  "existing",
  "empty",
  "absent",
  "partial",
] as const)("C-CODEX-30 a %s hook path drives status only after a matching session header", (state) => {
  for (const id of [owner, "other", ""]) {
    const { watcher, path, attach, raw, boundaries, drops } = watch();
    const first = header(id);
    if (state === "existing")
      writeFileSync(path, `${first}\n${lines(record("task_started", "historical"))}`);
    if (state === "empty") writeFileSync(path, "");
    if (state === "partial") writeFileSync(path, first.slice(0, 12));
    attach();
    if (state !== "existing") {
      if (state !== "partial") appendFileSync(path, first.slice(0, 12));
      watcher.scan();
      expect(boundaries).toEqual([]);
      appendFileSync(path, `${first.slice(12)}\n`);
    }
    appendFileSync(path, lines(start, end));
    watcher.scan();
    expect(raw.slice(-2)).toEqual([start, end]);
    expect(boundaries).toEqual(
      id === owner
        ? [
            { type: "task_started", turnId: "current" },
            { type: "task_complete", turnId: "current" },
          ]
        : [],
    );
    expect(drops).toEqual(id === owner ? [] : ["session_mismatch"]);
  }
});

test("C-CODEX-30 a genuine resume cursor skips saved turns and reports each new boundary", () => {
  const { path, watcher, raw, boundaries } = watch();
  writeFileSync(path, `${header(owner)}\n${lines(record("task_started", "historical"))}`);
  const cursor = seedCodexResumeCursor(path, owner);
  expect(cursor).toBeDefined();
  watcher.seedResume(cursor);
  watcher.startSeededResume();
  watcher.scan();
  expect(boundaries).toEqual([]);
  expect(raw).toEqual([]);
  appendFileSync(path, lines(start, end));
  watcher.scan();
  expect(boundaries).toEqual([
    { type: "task_started", turnId: "current" },
    { type: "task_complete", turnId: "current" },
  ]);
  expect(raw).toEqual([start, end]);
});

test("C-CODEX-30 a header that disappears during its read cannot authorize subsequent appends", () => {
  const { path } = watch();
  writeFileSync(path, "");
  const fd = openSync(path, "r");
  try {
    expect(() => readCodexRolloutHeader(fd, 64, owner)).toThrow(
      expect.objectContaining({ code: "ESTALE" }),
    );
  } finally {
    closeSync(fd);
  }
});

test("C-CODEX-30 a split header at the fresh startup hook can confirm the first live start", () => {
  const { watcher, path, boundaries } = watch();
  const first = header(owner);
  writeFileSync(path, first.slice(0, 12));
  watcher.observe(path, owner);
  appendFileSync(path, `${first.slice(12)}\n${lines(start)}`);
  watcher.scan();
  expect(boundaries).toEqual([{ type: "task_started", turnId: "current" }]);
});
