/** Distinguish a new explicit Codex prompt from a replay under one native turn ID (C-API-73). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { resetFakes } from "./helpers.ts";
import { startCodexPromptSession } from "./session-prompt-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

async function setup() {
  const h = await startCodexPromptSession();
  const receipts: ElwoodDeliveryEvent[] = [];
  h.session.on("delivery", (e) => receipts.push(e));
  vi.useFakeTimers();
  const send = (text: string, sendId: string) =>
    h.session.sendPrompt(text, { inputTarget: "unchecked", sendId });
  return { ...h, receipts, send };
}

test("C-API-73 replayed text under an active ID cannot deliver a second send or release its successor", async () => {
  const { pty, session, trySubmit, send, receipts } = await setup();
  const a = send("same", "1");
  await vi.advanceTimersByTimeAsync(500);
  await a;
  await trySubmit("same", "root");
  const b = send("same", "2");
  const controller = new AbortController();
  const third = session.sendPrompt("third", {
    inputTarget: "unchecked",
    signal: controller.signal,
  });
  const aborted = expect(third).rejects.toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "none" },
  });
  await vi.advanceTimersByTimeAsync(500);
  await b;
  await trySubmit("same", "root");
  expect(receipts).toMatchObject([{ sendId: "1", outcome: "delivered" }]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(receipts).toMatchObject([
    { sendId: "1", outcome: "delivered" },
    { sendId: "2", outcome: "unconfirmed", reason: "timeout" },
  ]);
  controller.abort();
  await aborted;
  expect(pty.writes).toEqual(["\x1b[200~same\x1b[201~", "\r", "\x1b[200~same\x1b[201~", "\r"]);
});

test("C-API-73 foreign, subagent, and earlier submit echoes cannot claim the active prompt", async () => {
  const { pty, session, trySubmit, send, receipts } = await setup();
  const first = send("first", "1");
  await vi.advanceTimersByTimeAsync(500);
  await first;
  await trySubmit("first", "root");
  const second = send("second", "2");
  await vi.advanceTimersByTimeAsync(500);
  await second;
  const hook = {
    cwd: session.cwd,
    session_id: "codex-id",
    hook_event_name: "UserPromptSubmit",
    turn_id: "root",
    prompt: "second",
  };
  await pty.dispatchHook(session.elwoodSessionId, { ...hook, session_id: "foreign" });
  await pty.dispatchHook(session.elwoodSessionId, { ...hook, agent_id: "child" });
  await trySubmit("first", "root");
  expect(receipts).toHaveLength(1);
  await trySubmit("second", "root");
  await trySubmit("second", "root");
  expect(receipts).toMatchObject([
    { sendId: "1", outcome: "delivered", turnId: "root" },
    { sendId: "2", outcome: "delivered", turnId: "root" },
  ]);
});

test("C-API-73 an echo before the explicit prompt's Enter cannot establish shared-turn delivery", async () => {
  const { pty, send, receipts, trySubmit } = await setup();
  const first = send("first", "1");
  await vi.advanceTimersByTimeAsync(500);
  await first;
  await trySubmit("first", "root");
  const second = send("second", "2");
  await vi.advanceTimersByTimeAsync(0);
  expect(pty.writes.at(-1)).toBe("\x1b[200~second\x1b[201~");
  await trySubmit("second", "root");
  await vi.advanceTimersByTimeAsync(500);
  await second;
  await trySubmit("second", "root");
  expect(receipts).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(receipts[1]).toMatchObject({ sendId: "2", outcome: "unconfirmed", reason: "timeout" });
});
