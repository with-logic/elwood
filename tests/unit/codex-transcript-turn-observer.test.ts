/** A failing lifecycle observer on a verified Codex rollout cannot consume its record (C-CODEX-20). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { createCodexTranscriptWatcher } from "../../src/codex/session/transcript.ts";
import { CodexTurnCommit } from "../../src/codex/session/turn-commit.ts";
import type { CodexEventMap } from "../../src/codex/session/types.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { onNativeBoundary } from "../../src/core/simple/native-boundary.ts";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";
import { tempDirForUnit } from "./helpers.ts";

const observerWarning = "codex_transcript_turn_observer_error";
const survey = readFileSync(
  new URL("../fixtures/codex-0.175.0/signals/rejected-turn.jsonl", import.meta.url),
  "utf8",
)
  .trimEnd()
  .split("\n")
  .map((line) => {
    const row: unknown = JSON.parse(line);
    if (!isSurveyEntry(row)) throw new Error("Invalid Codex rejected-turn fixture");
    return row;
  });
function recordedTask(name: string) {
  const row = survey.find((entry) => entry.source === "log" && entry.name === name);
  if (!isRecord(row?.detail)) throw new Error(`Missing Codex rollout record ${name}`);
  return row.detail;
}
const started = recordedTask("event_msg/task_started");
const failed = recordedTask("event_msg/task_complete");
const privateError = new Error("private observer message");

function fixture() {
  vi.useFakeTimers();
  const emitter = new TypedEmitter<CodexEventMap>();
  const path = join(tempDirForUnit(), "rollout.jsonl");
  writeFileSync(path, '{"type":"session_meta","payload":{"id":"thread"}}\n', { mode: 0o600 });
  const warnings: ElwoodWarningEvent[] = [];
  const order: string[] = [];
  const sink = {
    elwoodSessionId: "elwood",
    closing: new AbortController(),
    emitWarnings: (batch: readonly ElwoodWarningEvent[]) => {
      warnings.push(...batch);
      order.push(...batch.map(({ code }) => code));
    },
  };
  const session = {
    observeVerifiedBoundary: (): (() => void) | undefined => undefined,
    settleVerifiedRollout: () => {},
    captureHeldEnd: () => undefined,
    retryHeldEnd: undefined,
    turnCommit: new CodexTurnCommit(() => {}, { within: () => Promise.resolve(false) }, sink),
  };
  const wired = createCodexTranscriptWatcher(
    "elwood",
    emitter,
    () => sink,
    () => session,
  );
  wired.watcher.observe(path, "thread");
  onTestFinished(() => {
    wired.finishSafely();
    vi.useRealTimers();
  });
  const rawItems: unknown[] = [];
  const activities: CodexEventMap["activity"][] = [];
  emitter.on("codex:transcript", ({ item }) => {
    order.push("raw");
    rawItems.push(item);
  });
  emitter.on("activity", (event) => {
    order.push(event.kind);
    activities.push(event);
  });
  const append = (...items: unknown[]) =>
    appendFileSync(path, `${items.map((r) => JSON.stringify(r)).join("\n")}\n`);
  return { ...wired, emitter, session, append, warnings, order, rawItems, activities };
}

test.each([
  [
    "throw",
    () => {
      throw privateError;
    },
  ],
  ["reject", () => Promise.reject(privateError)],
] as const)("C-CODEX-20 turn listeners that %s keep their own diagnostic and leave rollout delivery live", async (_mode, fail) => {
  const { watcher, emitter, session, append, order, warnings, rawItems, activities } = fixture();
  emitter.on("codex:transcript", () => {
    throw new Error("private raw listener");
  });
  emitter.on("status", fail);
  const status = () => emitter.emit("status", { elwoodSessionId: "elwood", status: "running" });
  vi.spyOn(session, "observeVerifiedBoundary").mockImplementation(() => {
    status();
    return undefined;
  });
  const commit = vi.spyOn(session.turnCommit, "observe");
  const off = onNativeBoundary(session, status);
  onTestFinished(off);
  append(started, failed);
  watcher.scan();
  expect(commit.mock.calls).toEqual([[started], [failed]]);
  expect(rawItems).toEqual([started, failed]);
  if (!isRecord(failed["payload"])) throw new Error("Missing failed task payload");
  expect(activities).toMatchObject([
    { kind: "other", raw: started },
    { kind: "other", raw: failed },
    { kind: "turn_failure", turnId: failed["payload"]["turn_id"] },
  ]);
  expect(order).toEqual(["raw", "other", "raw", "other", "turn_failure"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(warnings.map(({ code }) => code).sort()).toEqual([
    observerWarning,
    "transcript_listener_error",
  ]);
  expect(warnings.find(({ code }) => code === "transcript_listener_error")).toMatchObject({
    channel: "codex:transcript",
  });
  expect(JSON.stringify(warnings)).not.toMatch(/private|rollout\.jsonl/);
  append(started);
  await vi.advanceTimersByTimeAsync(250);
  expect(order.slice(-2)).toEqual(["raw", "other"]);
  expect(warnings).toHaveLength(2);
});

test("C-LIFE-10 final drain reports a turn observer throw after the record and before exit", () => {
  const { finishSafely, session, append, order } = fixture();
  vi.spyOn(session.turnCommit, "observe").mockImplementation(() => {
    throw privateError;
  });
  const boundary = vi.fn();
  onTestFinished(onNativeBoundary(session, boundary));
  append(failed);
  finishSafely(() => order.push("exit"));
  expect(boundary).toHaveBeenCalledOnce();
  expect(order).toEqual(["raw", "other", "turn_failure", observerWarning, "exit"]);
});
test("C-LIFE-10 a directly returned observer promise rejecting after exit stays contained", async () => {
  const { finishSafely, session, append, order, warnings } = fixture();
  const late = Promise.withResolvers<void>();
  vi.spyOn(session.turnCommit, "observe").mockImplementation(() => late.promise);
  append(failed);
  finishSafely(() => order.push("exit"));
  late.reject(privateError);
  await vi.advanceTimersByTimeAsync(0);
  expect(order).toEqual(["raw", "other", "turn_failure", "exit"]);
  expect(warnings).toEqual([]);
});

test("C-CODEX-20 legacy finalizers still run after public record delivery", () => {
  const { watcher, session, append, order } = fixture();
  vi.spyOn(session, "observeVerifiedBoundary").mockReturnValue(() => order.push("finalize"));
  append(failed);
  watcher.scan();
  expect(order).toEqual(["raw", "other", "turn_failure", "finalize"]);
});
