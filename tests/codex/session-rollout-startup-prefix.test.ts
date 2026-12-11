/** Uncertain first-turn history holds queued input until a safe turn boundary (§7A.3). */
import { appendFileSync, chmodSync, unlinkSync, writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import * as cursorIo from "../../src/core/transcript/cursor-io.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

test.each([
  ["short read", "transcript_read_error"],
  ["unreadable", "transcript_read_error"],
  ["invalid header", "transcript_records_dropped"],
  ["missing start", "transcript_records_dropped"],
  ["oversized", "transcript_records_dropped"],
] as const)("C-CODEX-30 a %s startup prefix cannot release queued input", async (condition, code) => {
  const { session, path, append, attach, stopHook } = await launch();
  const { start } = boundaries("plain-turn");
  if (condition === "short read") {
    vi.spyOn(cursorIo, "readTranscriptBytes").mockReturnValueOnce(Buffer.alloc(0));
  } else if (condition === "unreadable") {
    append(start);
    chmodSync(path, 0o666);
  } else if (condition === "oversized") {
    append(start, "s".repeat(1024 * 1024));
  } else if (condition === "invalid header") {
    writeFileSync(path, "private-invalid-header\n");
    append(start);
  } else {
    writeFileSync(
      path,
      '{"type":"session_meta","payload":{"id":"codex-1"}}\nprivate-invalid-start\n',
    );
  }
  const warnings: unknown[] = [];
  session.on("warning", (event) => warnings.push(event));
  const sent = session.sendMessage("queued after startup");
  void sent.catch(() => {});
  await attach();
  await vi.advanceTimersByTimeAsync(300);
  expect(warnings).toEqual([expect.objectContaining({ code })]);
  expect(JSON.stringify(warnings)).not.toContain("private-invalid");
  expect(session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual([]);
  await stopHook(start.payload.turn_id);
  await vi.advanceTimersByTimeAsync(500);
  await sent;
  expect(ptys[0]!.writes).toEqual(["\x1b[200~queued after startup\x1b[201~", "\r"]);
});

test.each([
  "rollout_turn_ended",
  "rendered_turn_ended",
] as const)("C-CODEX-30 %s releases a queued message after an unverified startup prefix", async (evidence) => {
  const { session, path, attach, append, paint, poll } = await launch();
  appendFileSync(path, "invalid-first-turn-record\n");
  const queued = session.sendMessage("after recovery");
  void queued.catch(() => {});
  await attach();
  await poll();
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "initial_ready",
      reason: expect.stringContaining("unverified"),
    }),
  );
  expect(ptys[0]!.writes).toEqual([]);

  const { start, end } = boundaries("esc-interrupt");
  if (evidence === "rollout_turn_ended") {
    append(start);
    await poll();
  } else {
    await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  }
  expect(ptys[0]!.writes).toEqual([]);
  if (evidence === "rollout_turn_ended") {
    append(end);
    await poll();
  } else {
    await paint(tty(capturedFrame("codex-0.174.0/composer/interrupted-70")));
  }
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence,
      from: "running",
      to: "ready",
    }),
  );
  await vi.advanceTimersByTimeAsync(500);
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after recovery\x1b[201~", "\r"]);
  await queued;
});

function firstPathHook(
  elwoodSessionId: string,
  cwd: string,
  path: string,
  nativeSessionId: string,
) {
  return ptys[0]!.dispatchHook(elwoodSessionId, {
    cwd,
    session_id: nativeSessionId,
    transcript_path: path,
    hook_event_name: "PreCompact",
    trigger: "manual",
    turn_id: "previous",
  });
}

test("C-CODEX-30 an invalidated provisional file cannot promote its earlier open turn", async () => {
  const { session, cwd, path, append, attach, poll, stopHook } = await launch();
  const { start } = boundaries("plain-turn");
  const observed: unknown[] = [];
  const warnings: unknown[] = [];
  session.on("warning", (event) => warnings.push(event));
  session.on("codex:transcript", (event) => observed.push(event.item));
  await firstPathHook(session.elwoodSessionId, cwd, path, "codex-1");
  append(start);
  await poll();
  expect(observed).toEqual([start]);
  chmodSync(path, 0o666);
  await poll();
  await attach();
  expect(session.statusDecisions()).not.toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_started" }),
  );
  expect(warnings).toEqual([
    expect.objectContaining({ code: "transcript_read_error", lastErrorCode: "ESTALE" }),
  ]);
  expect(session.status).toBe("running");
  await stopHook(start.payload.turn_id);
  expect(session.status).toBe("ready");
});

test("C-CODEX-30 an authenticated hook rechecks a path first claimed by a different session", async () => {
  const { session, cwd, path, append, attach } = await launch();
  const { start } = boundaries("plain-turn");
  await firstPathHook(session.elwoodSessionId, cwd, path, "other");
  append(start);
  await attach();
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_started" }),
  );
});

test("C-CODEX-30 a file replaced after a failed prefix read stays public-only", async () => {
  const { session, path, append, attach, poll } = await launch();
  vi.spyOn(cursorIo, "readTranscriptBytes").mockImplementationOnce(() => {
    unlinkSync(path);
    return Buffer.alloc(0);
  });
  await attach();
  const { start } = boundaries("plain-turn");
  const observed: unknown[] = [];
  session.on("codex:transcript", (event) => observed.push(event.item));
  append(start);
  await poll();
  expect(observed).toEqual([start]);
  expect(session.statusDecisions()).not.toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_started" }),
  );
});

test.each([
  "absent",
  "unreadable",
] as const)("C-CODEX-30 an initially %s provisional path preserves its startup diagnosis", async (state) => {
  const { session, cwd, path, attach } = await launch();
  if (state === "absent") unlinkSync(path);
  else chmodSync(path, 0o666);
  const warnings: string[] = [];
  session.on("warning", (event) => warnings.push(event.code));
  await firstPathHook(session.elwoodSessionId, cwd, path, "codex-1");
  await attach();
  expect(warnings).toEqual(state === "absent" ? [] : ["transcript_read_error"]);
  expect(session.status).toBe(state === "absent" ? "ready" : "running");
});
