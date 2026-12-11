/** Startup fallback still belongs to the active Codex session and visible input gate (§7A.3). */
import { appendFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import type { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { ptys } from "./helpers.ts";
import { folderAccess175 } from "./launch-trust-frames.ts";
import { recordedSuccessor } from "./rollout-successor.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

async function openTurn() {
  const h = await launch();
  const { start, end } = boundaries("esc-interrupt");
  h.append(start);
  const queued = h.session.sendMessage("after the raw turn");
  void queued.catch(() => {});
  await h.attach();
  return { ...h, turnId: start.payload.turn_id, end, queued };
}

test("C-CODEX-30 only the current session and turn can use a Stop for startup readiness", async () => {
  const { session, cwd, stopHook, turnId, queued } = await openTurn();
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "Stop",
    session_id: "nested",
    turn_id: turnId,
    stop_hook_active: false,
    cwd,
  });
  await stopHook("older");
  await vi.advanceTimersByTimeAsync(500);
  expect(session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual([]);
  await stopHook(turnId);
  await vi.advanceTimersByTimeAsync(600);
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "hook_turn_ended", to: "ready" }),
  );
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after the raw turn\x1b[201~", "\r"]);
  await queued;
});

test("C-CODEX-30 clearing trust before the first turn ends leaves the message queued", async () => {
  const { session, paint, cwd, append, end, queued } = await openTurn();
  await paint(tty(folderAccess175(100, cwd)));
  expect(session.status).toBe("blocked");
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(500);
  expect(session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual([]);
  append(end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after the raw turn\x1b[201~", "\r"]);
  await queued;
});

test("C-API-42 the first verified end contains status observer failure and releases input", async () => {
  const { session, append, end, queued } = await openTurn();
  const observed: string[] = [];
  session.on("warning", ({ code }) => observed.push(code));
  session.on("status", ({ status }) => {
    if (status === "ready") throw new Error("listener failed");
  });
  append(end);
  await vi.advanceTimersByTimeAsync(600);
  expect(observed).toContain("initial_ready_fallback");
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after the raw turn\x1b[201~", "\r"]);
  await queued;
});

test.each([
  "same scan",
  "next bounded scan",
  "partial row",
] as const)("C-CODEX-30 a successor in the %s keeps the first completion from releasing queued input", async (where) => {
  const { append, path, end, poll, session, queued, stopHook } = await openTurn();
  const next = recordedSuccessor();
  await session.sendKeys("second prompt\r");
  const ready: string[] = [];
  session.on("status", ({ status }) => ready.push(status));
  append(end);
  if (where === "next bounded scan") {
    // The first scan may read 16 chunks of 256 KiB; the next start lies past that boundary.
    const row = `${JSON.stringify("x".repeat(256 * 1024 - 3))}\n`;
    appendFileSync(path, row.repeat(16));
  }
  if (where === "partial row") {
    const record = JSON.stringify(next.start);
    appendFileSync(path, record.slice(0, -1));
    await poll();
    await stopHook("retired-older-turn");
    expect(ready).not.toContain("ready");
    appendFileSync(path, `${record.slice(-1)}\n`);
  } else append(next.start);
  await vi.advanceTimersByTimeAsync(650);
  expect(ready).not.toContain("ready");
  expect(ptys[0]!.writes).toEqual(["second prompt\r"]);
  append(next.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual([
    "second prompt\r",
    "\x1b[200~after the raw turn\x1b[201~",
    "\r",
  ]);
  await queued;
});

test("C-CODEX-30 a successor written while trust holds retains the queue after clearance", async () => {
  const { cwd, append, end, poll, paint, queued, session } = await openTurn();
  const next = recordedSuccessor();
  await paint(tty(folderAccess175(100, cwd)));
  append(end);
  await poll();
  expect(session.status).toBe("blocked");
  append(next.start);
  // Clear the dialog before the next poll reads B.
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(500);
  expect(session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual([]);
  append(next.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after the raw turn\x1b[201~", "\r"]);
  await queued;
});

test("C-CODEX-30 a physical successor holds the queue before its rollout start appears", async () => {
  const { append, attach, poll, session, paint } = await launch();
  const { start, end } = boundaries("esc-interrupt");
  append(start);
  await attach();
  await paint(codexTty(codexComposer));
  const next = recordedSuccessor();
  const sent = session.sendPrompt("physical successor");
  await vi.advanceTimersByTimeAsync(500);
  expect(ptys[0]!.writes).toContain("\r");
  await sent;
  const queued = session.sendMessage("after the raw turn");
  void queued.catch(() => {});
  append(start, end); // A duplicate start for A cannot adopt the physical successor.
  await poll();
  expect(session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(["\x1b[200~physical successor\x1b[201~", "\r"]);
  append(next.start, next.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes.at(-2)).toBe("\x1b[200~after the raw turn\x1b[201~");
  await queued;
});

test("C-CODEX-30 a trust frame waiting to render keeps the committed end from releasing readiness", async () => {
  const { cwd, append, end, session, poll, paint, queued } = await openTurn();
  const ready: string[] = [];
  session.on("status", ({ status }) => ready.push(status));
  append(end);
  ptys[0]!.emitData(tty(folderAccess175(100, cwd)));
  // A Stop or poll can synchronously scan after bytes arrive and before xterm classifies them.
  (session as CodexSessionImpl).scanTranscript();
  expect(ready).not.toContain("ready");
  await poll();
  expect(session.status).toBe("blocked");
  expect(ptys[0]!.writes).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes.at(-2)).toBe("\x1b[200~after the raw turn\x1b[201~");
  await queued;
});

test("C-CODEX-30 a second verified root start supersedes the first, and later turns leave startup", async () => {
  const { session, append, end, poll, queued } = await openTurn();
  const next = recordedSuccessor();
  append(next.start, end);
  await poll();
  expect(ptys[0]!.writes).toEqual([]);
  append(next.end);
  await vi.advanceTimersByTimeAsync(600);
  await queued;
  const decisions = session.statusDecisions();
  append(next.start, next.end);
  await poll();
  expect(session.statusDecisions()).toEqual(decisions);
});
