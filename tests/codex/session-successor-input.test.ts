/** A physical Codex prompt can start a successor while another turn is still on screen (PRD §5.7). */
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";
import { codexSmallComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys } from "./helpers.ts";

const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));
const recording = new URL("../fixtures/codex-0.175.0/signals/rejected-turn.jsonl", import.meta.url);
const rows = readFileSync(recording, "utf8")
  .trimEnd()
  .split("\n")
  .map((line) => {
    const row: unknown = JSON.parse(line);
    assert(isSurveyEntry(row));
    return row;
  });

function detail(source: "hook" | "log", name: string) {
  const row = rows.find((row) => row.source === source && row.name === name);
  assert(isRecord(row?.detail), `Missing ${source} ${name} in rejected turn`);
  return row.detail;
}

const started = detail("log", "event_msg/task_started")["payload"];
const completion = detail("log", "event_msg/task_complete");
const rejected = completion["payload"];
const submit = detail("hook", "UserPromptSubmit");
assert(isRecord(started) && typeof started["turn_id"] === "string");
assert(isRecord(rejected) && isRecord(rejected["error"]));
const turnId = started["turn_id"];
assert(rejected["turn_id"] === turnId && submit["turn_id"] === turnId);

async function launch() {
  const harness = await start();
  const { session } = harness;
  assert(session instanceof CodexSessionImpl);
  const path = join(session.cwd, "rollout.jsonl");
  writeFileSync(path, '{"type":"session_meta","payload":{"id":"codex-1"}}\n', { mode: 0o600 });
  await becomeReady(session.elwoodSessionId, session.cwd, { transcript_path: path });
  const hook = (prompt: string, submittedTurnId = turnId) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      ...submit,
      prompt,
      turn_id: submittedTurnId,
      session_id: "codex-1",
      transcript_path: path,
      cwd: session.cwd,
    });
  return { ...harness, session, hook, path };
}

test.each([
  {
    order: "verified start first",
    async confirm(start: () => void, hook: () => Promise<unknown>) {
      start();
      await hook();
    },
  },
  {
    order: "submit echo first",
    async confirm(start: () => void, hook: () => Promise<unknown>) {
      await hook();
      start();
    },
  },
])("C-API-31 a rendered-only turn's successor releases queued input after rejection ($order)", async ({
  confirm,
}) => {
  const { session, paint, writes, hook, warnings, activities, path } = await launch();
  await paint(working);
  expect(session.status).toBe("running");
  const sent = session.sendPrompt("successor");
  const queued = session.sendMessage("held message");
  void queued.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  expect(writes()).toEqual([paste("successor"), "\r"]);
  expect(session.inputConfirmation.awaitsSuccessor).toBe(true);

  await confirm(
    () => session.inputConfirmation.observeVerifiedStart(turnId),
    () => hook("successor"),
  );
  // The matching failed task has no Stop. The confirmation must clear the hold
  // so the rejected turn's own end can release the queue.
  expect(session.inputConfirmation.awaitsSuccessor).toBe(false);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warnings.map(({ code }) => code)).not.toContain("prompt_start_unconfirmed");
  expect(writes()).toEqual([paste("successor"), "\r"]);
  appendFileSync(path, `${JSON.stringify(completion)}\n`);
  await vi.advanceTimersByTimeAsync(250);
  expect(activities).toContainEqual(expect.objectContaining({ kind: "turn_failure", turnId }));
  await paint(working);
  await paint(codexTty(codexSmallComposer));
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("successor"), "\r", paste("held message"), "\r"]);
  await queued;
});

test.each([
  { method: "sendPrompt", expectedEnters: 1, activeTurnId: "older-turn" },
  { method: "sendGuidance", expectedEnters: 2, activeTurnId: turnId },
] as const)("C-API-31 C-API-37 $method writes $expectedEnters Enter(s) when a verified start precedes the submit echo", async ({
  method,
  expectedEnters,
  activeTurnId,
}) => {
  const { session, paint, writes, hook } = await launch();
  await hook("older", activeTurnId);
  const sent = session[method]("draft");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  session.inputConfirmation.observeVerifiedStart(turnId);
  await paint(codexTty(codexSmallComposer.replace("Ask Codex to do anything", "draft")));
  await vi.advanceTimersByTimeAsync(999);
  expect(writes()).toEqual([paste("draft"), "\r"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(writes().filter((write) => write === "\r")).toHaveLength(expectedEnters);
});

test("a foreign submit echo cannot confirm Enter and a working dialog clearance can", async () => {
  const { session, writes, warnings } = await launch();
  const sent = session.sendPrompt("work");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  expect(writes()).toEqual([paste("work"), "\r"]);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    ...submit,
    prompt: "work",
    session_id: "other-session",
    cwd: session.cwd,
  });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warnings.map(({ code }) => code)).toContain("prompt_start_unconfirmed");

  session.submitEvidence("hook_turn_ended");
  const next = session.sendMessage("next");
  await vi.advanceTimersByTimeAsync(150);
  await next;
  session.submitEvidence("blocking_prompt_shown");
  session.submitEvidence("blocking_prompt_cleared", true);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warnings.filter(({ code }) => code === "prompt_start_unconfirmed")).toHaveLength(1);
});

test("clearing a dialog while a successor waits lets that successor's end release the queue", async () => {
  const { session, paint, writes, hook } = await launch();
  await paint(working);
  const sent = session.sendPrompt("successor");
  const held = session.sendMessage("held");
  void held.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  session.submitEvidence("blocking_prompt_shown");
  expect(session.status).toBe("blocked");
  session.submitEvidence("blocking_prompt_cleared", false);
  expect(session.status).toBe("running");
  expect(writes()).toEqual([paste("successor"), "\r"]);
  await hook("successor");
  expect(session.inputConfirmation.awaitsSuccessor).toBe(false);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "Stop",
    session_id: "codex-1",
    turn_id: turnId,
    cwd: session.cwd,
    stop_hook_active: false,
  });
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("successor"), "\r", paste("held"), "\r"]);
  await held;
});
