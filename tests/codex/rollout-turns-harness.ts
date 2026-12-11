/** Recorded Codex turn boundaries and virtual-clock session harness (PRD §7A.3, C-CODEX-30). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: CodexSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  try {
    for (const session of sessions.splice(0)) await session.teardown();
  } finally {
    resetFakes();
  }
});

export function boundaries(scenario: string) {
  const file = new URL(`../fixtures/codex-0.175.0/signals/${scenario}.jsonl`, import.meta.url);
  const records = readFileSync(file, "utf8")
    .trimEnd()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          source: string;
          name: string;
          detail?: { type: string; payload: { type: string; turn_id: string }; timestamp: string };
        },
    );
  const boundary = (names: readonly string[]) => {
    const record = records.find((row) => row.source === "log" && names.includes(row.name))?.detail;
    if (!record) throw new Error(`Missing ${names.join("/")} in ${scenario}`);
    return { type: record.type, payload: record.payload, timestamp: record.timestamp };
  };
  return {
    start: boundary(["event_msg/task_started"]),
    end: boundary(["event_msg/task_complete", "event_msg/turn_aborted"]),
  };
}

export async function launch() {
  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, '{"type":"session_meta","payload":{"id":"codex-1"}}\n', { mode: 0o600 });
  const session = await startCodex({ cwd });
  sessions.push(session);
  vi.useFakeTimers();
  const attach = () => becomeReady(session.elwoodSessionId, cwd, { transcript_path: path });
  const append = (...items: readonly unknown[]) => {
    for (const item of items) appendFileSync(path, `${JSON.stringify(item)}\n`);
  };
  const poll = () => vi.advanceTimersByTimeAsync(300);
  const paint = async (bytes: string) => {
    ptys[0]!.emitData(`\x1b[2J\x1b[H${bytes}`);
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
  };
  const stopHook = (turnId: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "Stop",
      session_id: "codex-1",
      turn_id: turnId,
      stop_hook_active: false,
      cwd,
    });
  return { session, cwd, path, attach, append, poll, paint, stopHook };
}
