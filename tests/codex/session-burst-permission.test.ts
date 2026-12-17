/** A late predecessor rollout cannot take the successor's native permission owner (C-API-73). */
import { afterEach, expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { approvalRequest } from "../helpers/codex-approval-survey.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { resetFakes } from "./helpers.ts";
import { startCodexPromptSession } from "./session-prompt-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  true,
  false,
])("C-API-73 a late root start preserves the next permission hold (successor start first: %s)", async (successorStartFirst) => {
  const { session, pty, trySubmit } = await startCodexPromptSession();
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
  vi.useFakeTimers();
  const send = (text: string) =>
    session.sendPrompt(text, { inputTarget: "unchecked", sendId: text });
  const a = send("A");
  const b = send("B");
  await vi.advanceTimersByTimeAsync(150);
  await a;
  await paintSettled(pty, session, codexTty(codexSmallComposer));
  await vi.advanceTimersByTimeAsync(5_350);
  await b;
  const start = (turnId: string) =>
    session.observeVerifiedBoundary({ phase: "start", type: "task_started", turnId });
  if (successorStartFirst) start("turn-b");
  start("turn-a");
  // An unassigned start cannot authorize an end or Stop before the identifying hook.
  const finalize = vi.fn();
  expect(
    session.observeVerifiedBoundary(
      { phase: "end", type: "task_complete", turnId: "turn-a" },
      finalize,
    ),
  ).toBeUndefined();
  expect(finalize).not.toHaveBeenCalled();
  await pty.dispatchHook(session.elwoodSessionId, {
    cwd: session.cwd,
    session_id: "codex-id",
    hook_event_name: "Stop",
    turn_id: "turn-a",
    stop_hook_active: false,
  });
  expect(session.status).toBe("running");
  await trySubmit("A", "turn-a");
  if (successorStartFirst) await vi.advanceTimersByTimeAsync(5_150);
  await trySubmit("B", "turn-b");
  expect(session.resolvePermissionOwner("turn-b")).toBe(session.submissionLedger.current);
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<{ behavior: "allow" }>();
  session.on("hook:PermissionRequest", () => {
    entered.resolve();
    return decision.promise;
  });
  const { transcript_path: _recordedPath, ...request } = approvalRequest;
  const permission = pty.dispatchHook(session.elwoodSessionId, {
    ...request,
    cwd: session.cwd,
    session_id: "codex-id",
    turn_id: "turn-b",
  });
  try {
    await entered.promise;
    const before = [...pty.writes];
    const c = send("C");
    void c.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual(before);
    decision.resolve({ behavior: "allow" });
    await permission;
    await paintSettled(pty, session, codexTty(codexSmallComposer));
    await vi.advanceTimersByTimeAsync(500);
    await c;
    expect(pty.writes.slice(before.length)).toEqual(["\x1b[200~C\x1b[201~", "\r"]);
  } finally {
    decision.resolve({ behavior: "allow" });
    await permission;
  }
});

test.each([
  undefined,
  "force",
] as const)("C-API-73 prompt mode %s waits for its own hook before the next paste", async (inputTarget) => {
  const { session, pty, trySubmit } = await startCodexPromptSession();
  vi.useFakeTimers();
  const send = (text: string) =>
    session.sendPrompt(text, inputTarget ? { inputTarget } : undefined);
  const first = send("first");
  const second = send("second");
  await vi.advanceTimersByTimeAsync(500);
  await first;
  expect(pty.writes).toEqual(["\x1b[200~first\x1b[201~", "\r"]);
  await trySubmit("first", "first-turn");
  await vi.advanceTimersByTimeAsync(500);
  await second;
  expect(pty.writes.slice(2)).toEqual(["\x1b[200~second\x1b[201~", "\r"]);
});
