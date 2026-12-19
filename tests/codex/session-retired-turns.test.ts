/** A replayed Codex turn cannot identify a newer physical Enter (C-API-73, C-CODEX-31). */
import { afterEach, expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import type { ElwoodDeliveryOutcome } from "../../src/index.ts";
import { resetFakes } from "./helpers.ts";
import {
  resumeCodexPromptSession,
  startCodexPromptSession,
  startCodexPromptSessionWithReceipts,
} from "./session-prompt-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  "fresh",
  "resumed",
  "full",
  "untracked",
])("C-CODEX-31 reject an old submit beyond 64 turns (%s)", async (mode) => {
  const resumed = mode === "resumed" || mode === "full";
  const h = await startCodexPromptSessionWithReceipts({ resumed });
  const { session, paint, trySubmit, tryStop, receipts } = h;
  vi.useFakeTimers();
  const send = async (text: string, sendId: string) => {
    const written = h.send(text, sendId);
    await vi.advanceTimersByTimeAsync(500);
    await written;
    expect(session.status).toBe("running");
  };
  const stop = async (turn_id: string) => {
    const result = await tryStop(turn_id);
    expect(result.exitCode).toBe(0);
  };
  if (mode === "full") {
    for (let i = 0; i < 1023; i++) await trySubmit("warmup", `prior-${i}`);
  }
  for (let i = 0; i <= 65; i++) {
    if (mode === "untracked" && i === 1) {
      const prior = session.sendMessage("ordinary");
      await vi.advanceTimersByTimeAsync(500);
      await prior;
      await paint();
      await vi.advanceTimersByTimeAsync(5000);
    }
    const id = `turn-${i}`;
    await send(id, id);
    await trySubmit(id, id);
    await stop(id);
    expect(session.status).toBe("ready");
    await paint();
  }
  await send("turn-0", "replacement");
  await trySubmit("turn-0", "turn-0");
  const replacement = () => receipts.filter((receipt) => receipt.sendId === "replacement");
  if (mode === "fresh") expect(replacement()).toEqual([]);
  await stop("turn-0");
  expect(session.status).toBe("running");
  if (mode === "full") {
    await trySubmit("turn-0", "prior-0");
    await stop("prior-0");
    expect(session.status).toBe("running");
  }
  await trySubmit("turn-0", "new");
  await stop("new");
  expect(session.status).toBe("ready");
  const expected: ElwoodDeliveryOutcome =
    mode === "fresh"
      ? { outcome: "delivered", turnId: "new" }
      : { outcome: "unconfirmed", reason: "untracked" };
  expect(replacement()).toMatchObject([expected]);
  if (mode === "full") {
    await paint();
    await send("distinct", "post-cap");
    await trySubmit("distinct", "turn-1");
    await stop("turn-1");
    expect(session.status).toBe("ready");
  }
});

test("C-CODEX-31 resuming a conversation starts with empty root histories", async () => {
  const initial = await startCodexPromptSession();
  await initial.session.sendMessage("first");
  await initial.trySubmit("first", "reused");
  await initial.tryStop("reused");
  expect(initial.session.status).toBe("ready");

  const resumed = await resumeCodexPromptSession(initial.session);
  expect(resumed.session.elwoodSessionId).toBe(initial.session.elwoodSessionId);
  await resumed.session.sendMessage("second");
  expect(resumed.session.status).toBe("running");
  await resumed.trySubmit("second", "reused");
  await resumed.tryStop("reused");
  expect(resumed.session.status).toBe("ready");
});

test("C-CODEX-31 Stop from a provisional submit cannot release the next prompt", async () => {
  const { session, trySubmit, tryStop, send, paint } = await startCodexPromptSessionWithReceipts();
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
  // Deliver the hook before the physical write resolves its reserved owner.
  const ledger = session.submissionLedger;
  const enter = ledger.forwardEnter;
  vi.spyOn(ledger, "forwardEnter").mockImplementationOnce((dispatch, steer) =>
    enter(async () => {
      await dispatch();
      await trySubmit("first", "early");
    }, steer),
  );
  await send("first", "a");
  await paint();
  await send("next", "b");
  expect(session.status).toBe("running");
  await tryStop("early");
  expect(session.status).toBe("running");
  await trySubmit("next", "latest");
  await tryStop("latest");
  expect(session.status).toBe("ready");
});
