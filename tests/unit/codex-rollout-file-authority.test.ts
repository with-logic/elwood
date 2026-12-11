/** Only records read from the verified file can change Codex turn status (§7A.3, C-CODEX-30). */
import {
  appendFileSync,
  chmodSync,
  openSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import type { CodexRolloutBoundary } from "../../src/codex/transcript/turn-end.ts";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/watcher.ts";
import { tempDirForUnit } from "./helpers.ts";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

const header = JSON.stringify({ type: "session_meta", payload: { id: "native" } });
function line(type: string) {
  return JSON.stringify({ type: "event_msg", payload: { type, turn_id: "first" } });
}

function watch(path: string) {
  const records: unknown[] = [];
  const errors: string[] = [];
  const boundaries: CodexRolloutBoundary[] = [];
  const watcher = new CodexTranscriptWatcher(
    "local",
    ({ item }) => records.push(item),
    { onReadError: ({ lastErrorCode }) => errors.push(lastErrorCode) },
    (b) => boundaries.push(b),
  );
  watcher.observe(path, "native");
  onTestFinished(() => watcher.finish());
  return { watcher, records, boundaries, errors };
}

test("C-CODEX-30 a file made writable by others keeps its public activity only", () => {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  writeFileSync(path, `${header}\n`, { mode: 0o600 });
  const { watcher, records, boundaries, errors } = watch(path);
  const start = line("task_started");
  const end = line("turn_aborted");
  appendFileSync(path, `${start}\n${end.slice(0, 20)}`);
  watcher.scan();
  chmodSync(path, 0o622);
  appendFileSync(path, `${end.slice(20)}\n`);
  watcher.scan();
  chmodSync(path, 0o600);
  appendFileSync(path, `${line("task_complete")}\n`);
  watcher.scan();
  expect(records).toEqual([JSON.parse(start), JSON.parse(end), JSON.parse(line("task_complete"))]);
  expect(errors).toEqual(["ESTALE"]);
  expect(boundaries).toEqual([{ type: "task_started", turnId: "first" }]);
});

test.each([
  "replacement",
  "symlink",
] as const)("C-CODEX-30 switching a rollout path to a %s keeps its public activity only", (kind) => {
  const dir = tempDirForUnit();
  const path = join(dir, "rollout.jsonl");
  const other = join(dir, "original.jsonl");
  writeFileSync(path, `${header}\n`);
  const { watcher, records, boundaries } = watch(path);
  renameSync(path, other);
  if (kind === "symlink") symlinkSync(other, path);
  else writeFileSync(path, `${header}\n`);
  const end = line("turn_aborted");
  appendFileSync(path, `${end}\n`);
  watcher.scan();
  expect(records).toEqual([JSON.parse(end)]);
  expect(boundaries).toEqual([]);
});

test("C-CODEX-30 a not-yet-created rollout binds at its first verified read", () => {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  const { watcher, records, boundaries } = watch(path);
  watcher.scan();
  const start = line("task_started");
  writeFileSync(path, `${header}\n${start}\n`);
  watcher.scan();
  expect(boundaries).toEqual([{ type: "task_started", turnId: "first" }]);
  expect(records).toEqual([JSON.parse(header), JSON.parse(start)]);
});

test("C-CODEX-30 a verified terminal partial record stays public-only", () => {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  writeFileSync(path, `${header}\n`);
  const { watcher, records, boundaries } = watch(path);
  const start = line("task_started");
  appendFileSync(path, start);
  watcher.finish();
  expect(records).toEqual([JSON.parse(start)]);
  expect(boundaries).toEqual([]);
});

test("C-CODEX-30 rechecks the opened descriptor after the path metadata matched", async () => {
  const dir = tempDirForUnit();
  const path = join(dir, "rollout.jsonl");
  const rotatedPath = join(dir, "rotated.jsonl");
  writeFileSync(path, `${header}\n`);
  const { watcher, records, boundaries, errors } = watch(path);

  const original = line("task_started");
  const rotated = line("turn_aborted");
  appendFileSync(path, `${original}\n`);
  writeFileSync(rotatedPath, `${header}\n${rotated}\n`);
  // Model rotation at open. Metadata describes the original inode and the descriptor reads the new one.
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  vi.mocked(openSync).withImplementation(
    (_path, flags) => fs.openSync(rotatedPath, flags),
    () => watcher.scan(),
  );
  expect(records).toEqual([JSON.parse(rotated)]);
  expect(boundaries).toEqual([]);
  expect(errors).toEqual(["ESTALE"]);
});
