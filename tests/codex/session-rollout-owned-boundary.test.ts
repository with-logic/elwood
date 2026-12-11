/** A classified Escape still settles its accepted ergonomic turn when rollout arbitration delays ready (§5.8). */
import { chmodSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { codexTurnIdentity } from "../../src/codex/accepted-turn.ts";
import { confirmDeferredRender } from "../../src/codex/session/turn-fallback.ts";
import { registerNativeIdle } from "../../src/core/simple/native-idle.ts";
import { runTurn } from "../../src/core/simple/turn.ts";
import { TurnIdentity } from "../../src/core/simple/turn-identity.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

test.each([
  "rollout",
  "fallback",
])("C-CODEX-30 the %s ready settles an accepted interrupted stream", async (source) => {
  const { session, append, attach, paint, poll } = await launch();
  const { start, end } = boundaries("esc-interrupt");
  await attach();
  await paint(codexTty(codexComposer));
  const turn = runTurn(session, "owned", {
    readNativeTurn: codexTurnIdentity,
    fallbackQuietMs: 10,
  });
  let settled = false;
  void turn.boundary.then(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(200);
  expect(ptys[0]!.writes).toContain("\r");
  append(start);
  await poll();
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    cwd: session.cwd,
    turn_id: start.payload.turn_id,
    model: "gpt-6-luna",
    prompt: "owned",
  });
  await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  await paint(tty(capturedFrame("codex-0.174.0/composer/interrupted-70")));
  expect(session.status).toBe("running");
  expect(settled).toBe(false);
  if (source === "rollout") append(end);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(session.status).toBe("ready");
  // Release the ergonomic paste receipt with a positively empty composer.
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(200);
  expect(settled).toBe(true);
});

test("C-CODEX-30 a deferred render from an older turn leaves the accepted stream pending", async () => {
  const { session, append, attach, paint, poll } = await launch();
  const older = boundaries("startup-trust");
  const owned = boundaries("esc-interrupt");
  await attach();
  await paint(codexTty(codexComposer));
  const turn = runTurn(session, "owned", {
    readNativeTurn: codexTurnIdentity,
    fallbackQuietMs: 10,
  });
  const settled = vi.fn();
  void turn.boundary.then(settled);
  await vi.advanceTimersByTimeAsync(200);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    cwd: session.cwd,
    turn_id: owned.start.payload.turn_id,
    prompt: "owned",
  });
  const statuses: string[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  const queued = session.sendMessage("queued after owned");
  const finishRenderedTurn = async (records: typeof owned) => {
    append(records.start);
    await poll();
    await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
    await paint(tty(capturedFrame("codex-0.174.0/composer/interrupted-70")));
    append(records.end);
    await poll();
    await paint(codexTty(codexComposer));
    await vi.advanceTimersByTimeAsync(200);
  };
  // The submit hook arrived before the next rollout poll read the previous turn.
  await finishRenderedTurn(older);
  expect(statuses).not.toContain("ready");
  expect(session.status).toBe("running");
  expect(ptys[0]!.writes.join("")).not.toContain("queued after owned");
  expect(settled).not.toHaveBeenCalled();
  await finishRenderedTurn(owned);
  await queued;
  expect(ptys[0]!.writes.join("")).toContain("queued after owned");
  expect(settled).toHaveBeenCalledOnce();
});

test("C-CODEX-30 earlier Stop and dialog clearance cannot release a newer submit hook", async () => {
  const { session, append, attach, poll, paint, stopHook } = await launch();
  const older = boundaries("startup-trust");
  const newer = boundaries("plain-turn");
  await attach();
  append(older.start);
  await poll();
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    cwd: session.cwd,
    turn_id: newer.start.payload.turn_id,
    prompt: "newer",
  });
  const statuses: string[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  await paint(codexCommandApprovalRender);
  await paint(codexTty(codexComposer));
  expect(statuses).toEqual(["blocked"]);
  append(older.end, older.end);
  await poll();
  await stopHook(older.start.payload.turn_id);
  expect(statuses).toEqual(["blocked"]);
  // A matching end can arrive even when its start was outside the live cursor.
  append(newer.end);
  await poll();
  expect(statuses).toEqual(["blocked", "ready"]);
});

test("C-API-48 a deferred frame releases only its matching accepted turn", () => {
  const session = { status: "ready" as const };
  registerNativeIdle(session, {
    capture: () => ({ isIdle: () => true, isReady: () => true }),
    subscribe: () => () => {},
  });
  const identity = new TurnIdentity(session, codexTurnIdentity);
  identity.beforeEnter("current");
  const hook = { hook_event_name: "UserPromptSubmit", turn_id: "accepted", prompt: "current" };
  identity.observe(hook);
  const idle = vi.fn();
  const off = identity.observeBoundary(vi.fn(), idle);
  confirmDeferredRender(session, "older", () => {});
  expect(idle).not.toHaveBeenCalled();
  confirmDeferredRender(session, "accepted", () => {});
  expect(idle).toHaveBeenCalledOnce();
  off();
});

test("C-CODEX-30 an older rollout's trailing idle waits for a fresh working edge of the accepted turn", async () => {
  const { session, path, append, attach, paint, poll } = await launch();
  const older = boundaries("startup-trust");
  const newer = boundaries("plain-turn");
  const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));
  const idle = codexTty(codexComposer);
  await attach();
  await paint(idle);
  const submitted = session.sendPrompt("newer");
  await vi.advanceTimersByTimeAsync(150);
  await submitted;
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    cwd: session.cwd,
    turn_id: newer.start.payload.turn_id,
    prompt: "newer",
  });
  const statuses: string[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  const queued = session.sendMessage("after new work");
  void queued.catch(() => {});
  await paint(working);
  append(older.start, older.end);
  await poll();
  await paint(idle);
  await vi.advanceTimersByTimeAsync(800);
  expect(statuses).toEqual([]);
  expect(ptys[0]!.writes.join("")).not.toContain("after new work");

  // Once this path loses ownership verification, only a new rendered work/idle pair can settle B.
  chmodSync(path, 0o666);
  append(newer.start, newer.end);
  await poll();
  expect(statuses).toEqual([]);
  await paint(working);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(800);
  await queued;
  expect(statuses).toContain("ready");
  expect(ptys[0]!.writes.join("")).toContain("after new work");
});
