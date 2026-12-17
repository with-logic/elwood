/** Codex explicit prompt bursts wait for the preceding send's native acceptance (C-API-73). */
import { afterEach, expect, test, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/codex/hooks/index.ts";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { resetFakes } from "./helpers.ts";
import { startCodexPromptSession } from "./session-prompt-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
async function setup() {
  const h = await startCodexPromptSession();
  const receipts: ElwoodDeliveryEvent[] = [];
  h.session.on("delivery", (event) => receipts.push(event));
  const send = (text: string, sendId: string) =>
    h.session.sendPrompt(text, { inputTarget: "unchecked", sendId });
  return { ...h, receipts, send };
}

test.each([
  4, 6, 8,
])("C-API-73 %i back-to-back prompts receive matching native receipts in FIFO order", async (size) => {
  const { send, receipts, pty, trySubmit } = await setup();
  vi.useFakeTimers();
  const texts = Array.from({ length: size }, (_, i) => `Scheduled test prompt ${i + 1}`);
  const sends = texts.map((text, i) => send(text, `send-${i}`));
  const writes: string[] = [];
  for (const [i, text] of texts.entries()) {
    await vi.advanceTimersByTimeAsync(500);
    writes.push(paste(text), "\r");
    expect(pty.writes).toEqual(writes);
    await sends[i];
    await trySubmit(text, `turn-${i}`);
    expect(receipts.at(-1)).toMatchObject({
      sendId: `send-${i}`,
      outcome: "delivered",
      turnId: `turn-${i}`,
    });
  }
  expect(receipts).toHaveLength(size);
});

test.each([
  true,
  false,
])("C-API-73 a timed-out prompt waits for a fresh empty composer (draft present: %s)", async (staged) => {
  const { send, receipts, pty, session, trySubmit } = await setup();
  vi.useFakeTimers();
  const first = send("first", "1");
  const second = send("second", "2");
  await vi.advanceTimersByTimeAsync(150);
  await first;
  const empty = codexTty(codexSmallComposer);
  const draft = empty.replace("› Ask Codex to do anything", "› first");
  await paintSettled(pty, session, staged ? draft : empty);
  await vi.advanceTimersByTimeAsync(4999);
  expect(pty.writes).toEqual([paste("first"), "\r"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(receipts).toMatchObject([{ sendId: "1", outcome: "unconfirmed", reason: "timeout" }]);
  if (staged) {
    expect(pty.writes).toEqual([paste("first"), "\r"]);
    await paintSettled(pty, session, empty);
  }
  await vi.advanceTimersByTimeAsync(350);
  expect(pty.writes).toContain(paste("second"));
  await second;
  await trySubmit("first", "late-first-turn");
  await trySubmit("second", "second-turn");
  expect(pty.writes).toEqual([paste("first"), "\r", paste("second"), "\r"]);
  expect(receipts).toMatchObject([
    { sendId: "1", outcome: "unconfirmed" },
    { sendId: "2", outcome: "delivered", turnId: "second-turn" },
  ]);
});

test("C-API-73 one session's unconfirmed prompt does not occupy another session's slot", async () => {
  const a = await setup();
  const b = await setup();
  vi.useFakeTimers();
  const first = a.session.sendPrompt("first", { inputTarget: "unchecked" });
  const next = a.send("next", "a");
  const other = b.send("independent", "b");
  await vi.advanceTimersByTimeAsync(500);
  await Promise.all([first, other]);
  expect(a.pty.writes).toEqual([paste("first"), "\r"]);
  expect(b.pty.writes).toEqual([paste("independent"), "\r"]);
  await b.trySubmit("independent", "turn-b");
  expect(b.receipts).toMatchObject([{ sendId: "b", outcome: "delivered" }]);
  await a.trySubmit("first", "turn-a1");
  await vi.advanceTimersByTimeAsync(350);
  await next;
  await a.trySubmit("next", "turn-a2");
  expect(a.receipts).toMatchObject([{ sendId: "a", outcome: "delivered", turnId: "turn-a2" }]);
});

test("C-API-73 a late identical echo cannot deliver the successor or admit another paste", async () => {
  const { send, receipts, pty, session, trySubmit } = await setup();
  vi.useFakeTimers();
  const sends = [send("same", "first"), send("same", "second"), send("third", "third")];
  await vi.advanceTimersByTimeAsync(150);
  await sends[0];
  await paintSettled(pty, session, codexTty(codexSmallComposer));
  await vi.advanceTimersByTimeAsync(5_350);
  await sends[1];
  await trySubmit("same", "late-turn");
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected Codex session");
  expect(session.resolvePermissionOwner("late-turn")).toBeUndefined();
  await pty.dispatchHook(session.elwoodSessionId, {
    cwd: session.cwd,
    session_id: "codex-id",
    hook_event_name: "Stop",
    turn_id: "late-turn",
    stop_hook_active: false,
  } satisfies CodexHookEventFor<"Stop">);
  expect(session.status).toBe("running");
  await vi.advanceTimersByTimeAsync(500);
  expect(receipts).toMatchObject([{ sendId: "first", reason: "timeout" }]);
  expect(pty.writes).toEqual([paste("same"), "\r", paste("same"), "\r"]);
  await paintSettled(pty, session, codexTty(codexSmallComposer));
  await vi.advanceTimersByTimeAsync(5_000);
  await sends[2];
  expect(receipts[1]).toMatchObject({ sendId: "second", reason: "timeout" });
  await trySubmit("third", "turn-three");
  expect(receipts.at(-1)).toMatchObject({ sendId: "third", outcome: "delivered" });
});

test("C-API-73 aborting a waiting sender preserves the gate against a foreign submit", async () => {
  const { send, receipts, pty, session, trySubmit } = await setup();
  vi.useFakeTimers();
  const first = send("first", "one");
  const controller = new AbortController();
  const skipped = session.sendPrompt("skipped", {
    signal: controller.signal,
    inputTarget: "unchecked",
  });
  const rejection = expect(skipped).rejects.toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "none" },
  });
  const next = send("next", "two");
  await vi.advanceTimersByTimeAsync(300);
  await first;
  controller.abort();
  await rejection;
  await pty.dispatchHook(session.elwoodSessionId, {
    cwd: session.cwd,
    session_id: "other-session",
    hook_event_name: "UserPromptSubmit",
    turn_id: "foreign",
    prompt: "first",
  } satisfies CodexHookEventFor<"UserPromptSubmit">);
  await vi.advanceTimersByTimeAsync(500);
  expect(receipts).toEqual([]);
  expect(pty.writes).toEqual([paste("first"), "\r"]);
  await trySubmit("first", "one");
  await vi.advanceTimersByTimeAsync(350);
  await next;
  await trySubmit("next", "two");
  expect(receipts.map(({ sendId }) => sendId)).toEqual(["one", "two"]);
});

test("C-API-73 a persistently staged draft makes the successor fail before writing", async () => {
  const { send, receipts, pty, session, trySubmit } = await setup();
  vi.useFakeTimers();
  const first = send("retained", "first");
  const rejected = expect(send("unsafe", "second")).rejects.toMatchObject({
    code: "wait_timeout",
    details: { dispatchStage: "none" },
  });
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await paintSettled(
    pty,
    session,
    codexTty(codexSmallComposer.replace("Ask Codex to do anything", "retained")),
  );
  await vi.advanceTimersByTimeAsync(5_000); // Native acceptance deadline.
  await vi.advanceTimersByTimeAsync(15_001); // Next writer’s composer-clearance deadline.
  await rejected;
  expect(receipts).toMatchObject([{ sendId: "first", reason: "timeout" }]);
  expect(pty.writes).toEqual([paste("retained"), "\r"]);
  const retry = send("safe", "third");
  await vi.advanceTimersByTimeAsync(350);
  expect(pty.writes).toEqual([paste("retained"), "\r"]);
  await paintSettled(pty, session, codexTty(codexSmallComposer));
  await vi.advanceTimersByTimeAsync(350);
  await retry;
  await trySubmit("safe", "third-turn");
  expect(receipts.at(-1)).toMatchObject({ sendId: "third", outcome: "delivered" });
});
