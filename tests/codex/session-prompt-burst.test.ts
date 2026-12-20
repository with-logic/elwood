/** Codex prompt bursts wait for native acceptance or its deadline and safe clearance (C-API-73). */
import { afterEach, expect, test, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/codex/hooks/index.ts";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { resetFakes } from "./helpers.ts";
import { startCodexPromptSessionWithReceipts as setup } from "./session-prompt-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

test.each([
  "empty",
  "no repaint",
  "draft visible before Enter",
  "retained draft",
])("C-API-73 a timed-out prompt admits a successor after %s", async (paint) => {
  const { send, receipts, pty, session, trySubmit } = await setup();
  vi.useFakeTimers();
  const first = send("first", "1");
  const second = send("second", "2");
  const draft = `${codexTty(codexSmallComposer.replace("Ask Codex to do anything", "first"))}\u001b[8G`;
  if (paint === "draft visible before Enter") await paintSettled(pty, session, draft);
  await vi.advanceTimersByTimeAsync(150);
  await first;
  const empty = codexTty(codexSmallComposer);
  if (paint === "empty") await paintSettled(pty, session, empty);
  if (paint === "retained draft") await paintSettled(pty, session, draft);
  await vi.advanceTimersByTimeAsync(4999);
  expect(pty.writes).toEqual([paste("first"), "\r"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(receipts).toMatchObject([{ sendId: "1", outcome: "unconfirmed", reason: "timeout" }]);
  const predecessor = [paste("first"), "\r"];
  if (paint === "retained draft") predecessor.push("\r");
  if (paint === "retained draft" || paint === "draft visible before Enter") {
    await vi.advanceTimersByTimeAsync(350);
    expect(pty.writes).toEqual(predecessor);
    await paintSettled(pty, session, empty);
  }
  await vi.advanceTimersByTimeAsync(350);
  expect(pty.writes).toContain(paste("second"));
  await second;
  await trySubmit("first", "late-first-turn");
  await trySubmit("second", "second-turn");
  expect(pty.writes).toEqual([...predecessor, paste("second"), "\r"]);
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
  const { send, receipts, pty, session, trySubmit, tryStop } = await setup();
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
  expect((await tryStop("late-turn")).exitCode).toBe(0);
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

test("C-API-19 an acknowledged prompt still requires fresh clearance before a raw send", async () => {
  const { send, receipts, pty, session, trySubmit } = await setup();
  vi.useFakeTimers();
  const first = send("retained", "first");
  const rejected = expect(session.sendMessage("unsafe")).rejects.toMatchObject({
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
  await vi.advanceTimersByTimeAsync(3_000);
  await trySubmit("retained", "first-turn");
  await vi.advanceTimersByTimeAsync(12_001);
  await rejected;
  expect(receipts).toMatchObject([{ sendId: "first", outcome: "delivered" }]);
  expect(pty.writes).toEqual([paste("retained"), "\r"]);
  const retry = session.sendMessage("safe");
  await vi.advanceTimersByTimeAsync(350);
  expect(pty.writes).toEqual([paste("retained"), "\r"]);
  await paintSettled(pty, session, codexTty(codexSmallComposer));
  await vi.advanceTimersByTimeAsync(350);
  await retry;
  expect(pty.writes).toEqual([paste("retained"), "\r", paste("safe"), "\r"]);
});

test("C-API-19 fresh clearance reserves the earlier raw sender while it waits for acceptance", async () => {
  const { send, pty, session, trySubmit } = await setup();
  vi.useFakeTimers();
  const first = send("first", "one");
  const raw = session.sendMessage("raw follows");
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await paintSettled(pty, session, codexTty(codexSmallComposer));
  await vi.advanceTimersByTimeAsync(100);
  const unchecked = send("unchecked follows", "two");
  await vi.advanceTimersByTimeAsync(250);
  expect(pty.writes).toEqual([paste("first"), "\r"]);
  await trySubmit("first", "first-turn");
  await vi.advanceTimersByTimeAsync(500);
  await Promise.all([raw, unchecked]);
  expect(pty.writes).toEqual([
    paste("first"),
    "\r",
    paste("raw follows"),
    "\r",
    paste("unchecked follows"),
    "\r",
  ]);
});
