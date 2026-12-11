/** Recorded Codex turn boundaries and virtual-clock session harness (PRD §7A.3, C-CODEX-30). */
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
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

type RecordedScenario =
  | "approval"
  | "esc-interrupt"
  | "interrupted-question"
  | "plain-turn"
  | "rejected-turn"
  | "startup-trust";

export function boundaries(scenario: RecordedScenario) {
  const file = new URL(`../fixtures/codex-0.175.0/signals/${scenario}.jsonl`, import.meta.url);
  const records = readFileSync(file, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => {
      const row: unknown = JSON.parse(line);
      assert(
        isRecord(row) && typeof row["source"] === "string" && typeof row["name"] === "string",
        `Invalid signal in ${scenario}`,
      );
      return { source: row["source"], name: row["name"], detail: row["detail"] };
    });
  const boundary = (names: readonly string[]) => {
    const row = records.find((row) => row.source === "log" && names.includes(row.name));
    assert(row, `Missing ${names.join("/")} in ${scenario}`);
    const detail = row.detail;
    assert(
      isRecord(detail) && detail["type"] === "event_msg" && typeof detail["timestamp"] === "string",
      `Invalid ${row.name} in ${scenario}`,
    );
    const payload = detail["payload"];
    assert(
      isRecord(payload) &&
        typeof payload["turn_id"] === "string" &&
        typeof payload["type"] === "string" &&
        `event_msg/${payload["type"]}` === row.name,
      `Invalid ${row.name} payload in ${scenario}`,
    );
    return {
      type: detail["type"],
      payload: { ...payload, type: payload["type"], turn_id: payload["turn_id"] },
      timestamp: detail["timestamp"],
    };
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
