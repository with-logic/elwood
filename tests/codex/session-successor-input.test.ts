/** Codex prompt confirmation and Enter recovery while another turn is active (C-API-31). */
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
import { becomeReady, ptys, rolloutHeader } from "./helpers.ts";

const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));
const draftFrame = codexTty(codexSmallComposer.replace("Ask Codex to do anything", "draft"));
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
const submit = detail("hook", "UserPromptSubmit");
assert(isRecord(started) && typeof started["turn_id"] === "string");
const turnId = started["turn_id"];
assert(submit["turn_id"] === turnId);

async function launch(headerSessionId = "codex-1") {
  const harness = await start();
  const { session } = harness;
  assert(session instanceof CodexSessionImpl);
  const file = join(session.cwd, "rollout.jsonl");
  await becomeReady(session.elwoodSessionId, session.cwd, { transcript_path: file });
  writeFileSync(file, rolloutHeader(headerSessionId), { mode: 0o600 });
  session.scanTranscript(); // Consume the header before counting subsequent turn records.
  const appendStart = (payload = started) =>
    appendFileSync(file, `${JSON.stringify({ type: "event_msg", payload })}\n`);
  const hook = (prompt: string, submittedTurnId = turnId) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      ...submit,
      prompt,
      turn_id: submittedTurnId,
      session_id: "codex-1",
      transcript_path: file,
      cwd: session.cwd,
    });
  return { ...harness, session, hook, appendStart, file };
}

test.each([
  { order: "verified start first", steps: ["start", "submit"] },
  { order: "submit echo first", steps: ["submit", "start"] },
] as const)("C-API-31 a matching echo confirms a prompt entered during a rendered-only turn ($order)", async ({
  steps,
}) => {
  const { session, paint, writes, hook, warnings, appendStart } = await launch();
  await paint(working);
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rendered_turn_started" }),
  );
  const sent = session.sendPrompt("successor");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  expect(writes()).toEqual([paste("successor"), "\r"]);

  const signals = {
    start: () => {
      appendStart();
      return vi.advanceTimersByTimeAsync(250);
    },
    submit: () => hook("successor"),
  };
  for (const step of steps) await signals[step]();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warnings.map(({ code }) => code)).not.toContain("prompt_start_unconfirmed");
  expect(writes()).toEqual([paste("successor"), "\r"]);
});

test.each([
  { laterStarts: [], expectedEnters: 2 },
  { laterStarts: ["distinct-successor"], expectedEnters: 1 },
])("C-API-31 a predecessor start first read after Enter allows $expectedEnters Enter(s) with later starts $laterStarts", async ({
  laterStarts,
  expectedEnters,
}) => {
  const { session, paint, writes, appendStart } = await launch();
  const observed = vi.fn<() => void>();
  session.on("codex:transcript", observed);
  await paint(working);
  const sent = session.sendPrompt("draft");
  await vi.advanceTimersByTimeAsync(100);
  appendStart(); // The first 250-ms poll is after the 150-ms Enter.
  await vi.advanceTimersByTimeAsync(50);
  await sent;
  expect(observed).not.toHaveBeenCalled();
  expect(writes()).toEqual([paste("draft"), "\r"]);
  for (const turnId of laterStarts)
    appendStart({ type: "task_started", turn_id: turnId, root_turn_id: turnId });
  await paint(draftFrame);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(observed).toHaveBeenCalledTimes(1 + laterStarts.length);
  expect(writes().filter((write) => write === "\r")).toHaveLength(expectedEnters);
});

test.each([
  { method: "sendPrompt", expectedEnters: 1, activeTurnId: "older-turn", header: "codex-1" },
  { method: "sendGuidance", expectedEnters: 2, activeTurnId: turnId, header: "codex-1" },
  { method: "sendPrompt", expectedEnters: 2, activeTurnId: "older-turn", header: "foreign" },
] as const)("C-API-31 C-API-37 $method sends $expectedEnters Enters before the echo", async (row) => {
  const { method, expectedEnters, activeTurnId, header } = row;
  const { session, paint, writes, hook, appendStart } = await launch(header);
  await hook("older", activeTurnId);
  const sent = session[method]("draft");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  appendStart();
  await paint(draftFrame);
  await vi.advanceTimersByTimeAsync(999);
  expect(writes()).toEqual([paste("draft"), "\r"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(writes().filter((write) => write === "\r")).toHaveLength(expectedEnters);
  await hook("draft");
});

test.each([
  { header: "codex-1", warningsExpected: 0 },
  { header: "foreign", warningsExpected: 1 },
])("C-API-31 post-ready rollout with $header header leaves $warningsExpected warnings", async (row) => {
  const { header, warningsExpected } = row;
  const { session, appendStart, warnings } = await launch(header);
  expect(session.status).toBe("ready");
  const observed = vi.fn();
  session.on("codex:transcript", observed);
  const sent = session.sendPrompt("first");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  appendStart();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(observed).toHaveBeenCalledWith(
    expect.objectContaining({ item: { type: "event_msg", payload: started } }),
  );
  expect(warnings.filter(({ code }) => code === "prompt_start_unconfirmed")).toHaveLength(
    warningsExpected,
  );
});

test("C-API-31 a root start replayed after truncation stays public and leaves Enter recovery active", async () => {
  const { session, file, appendStart, paint, writes, warnings } = await launch();
  appendFileSync(file, `${JSON.stringify({ padding: "x".repeat(2048) })}\n`);
  session.scanTranscript();
  const sent = session.sendPrompt("draft");
  await vi.advanceTimersByTimeAsync(150);
  await sent;

  const records: unknown[] = [];
  session.on("codex:transcript", ({ item }) => records.push(item));
  writeFileSync(file, rolloutHeader());
  appendStart();
  await paint(draftFrame);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(records).toContainEqual({ type: "event_msg", payload: started });
  expect(writes()).toEqual([paste("draft"), "\r", "\r"]);
  expect(warnings.filter(({ code }) => code === "prompt_start_unconfirmed")).toHaveLength(1);
});

test("C-API-31 a foreign submit echo cannot confirm Enter and a working dialog clearance can", async () => {
  const { session, writes, warnings } = await launch();
  const sent = session.sendPrompt("work");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  expect(writes()).toEqual([paste("work"), "\r"]);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    ...submit,
    prompt: "work",
    session_id: "other-session",
    transcript_path: null,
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
