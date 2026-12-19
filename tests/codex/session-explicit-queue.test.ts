/** Queue explicit running prompts on the native Tab route (C-API-73). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { composerClearKeys } from "../../src/core/input/constants.ts";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { capturedComposer as composer, startWorkingSession } from "./working-composer-fixture.ts";

test("unchecked prompts use the working composer’s Tab and admit successors after clearance", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const first = h.session.sendPrompt("first", { inputTarget: "unchecked", startupWaitMs: 5_000 });
  const second = h.session.sendPrompt("second", { inputTarget: "unchecked", startupWaitMs: 5_000 });
  void Promise.all([first, second]).catch(() => {});

  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("first"), "\t"]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  await first;
  expect(h.writes()).toEqual([paste("first"), "\t", paste("second")]);

  await h.paint(composer({ draft: "second" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("first"), "\t", paste("second"), "\t"]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(6_000);
  await second;
  expect(h.warnings).not.toContainEqual(
    expect.objectContaining({ code: "prompt_start_unconfirmed" }),
  );
});

test("an unconsumed Tab clears its owned draft before the next send", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const send = (text: string) =>
    h.session.sendPrompt(text, { inputTarget: "unchecked", startupWaitMs: 5_000 });
  const first = expect(send("failed")).rejects.toMatchObject({
    code: "wait_timeout",
    details: { dispatchStage: "submitted" },
  });
  void first.catch(() => {});
  const next = send("next");
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "failed" }));
  await vi.advanceTimersByTimeAsync(15_250);
  expect(h.writes()).toEqual([paste("failed"), "\t", composerClearKeys]);

  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(100);
  await first;
  expect(h.writes()).toEqual([paste("failed"), "\t", composerClearKeys, paste("next")]);
  await h.paint(composer({ draft: "next" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes().at(-1)).toBe("\t");
  await h.paint(composer());
  await next;
});

test("the failed Tab does not clear a caller's subsequent draft edit", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const send = h.session.sendPrompt("work", { inputTarget: "unchecked", startupWaitMs: 5_000 });
  const failed = expect(send).rejects.toMatchObject({ code: "wait_timeout" });
  void failed.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "work" }));
  await vi.advanceTimersByTimeAsync(200);
  await h.session.sendKeys("x");
  await h.paint(composer({ draft: "workx" }));
  await vi.advanceTimersByTimeAsync(15_000);
  await failed;
  expect(h.writes()).toEqual([paste("work"), "\t", "x"]);

  const next = h.session.sendPrompt("next", { inputTarget: "unchecked" });
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(500);
  expect(h.writes()).toEqual([paste("work"), "\t", "x"]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  await h.paint(composer({ draft: "next" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("work"), "\t", "x", paste("next"), "\t"]);
  await h.paint(composer());
  await next;
});

test("late native clearance releases a timed-out queue hold without clearing a replacement", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const send = (text: string) =>
    h.session.sendPrompt(text, { inputTarget: "unchecked", startupWaitMs: 5_000 });
  const first = expect(send("first")).rejects.toMatchObject({ code: "wait_timeout" });
  void first.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(200);
  await h.paint(composer({ draft: "replacement" }));
  await vi.advanceTimersByTimeAsync(15_000);
  await first;
  expect(h.writes()).toEqual([paste("first"), "\t"]);

  const second = send("second");
  void second.catch(() => {});
  await vi.advanceTimersByTimeAsync(50);
  expect(h.writes()).toEqual([paste("first"), "\t"]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  expect(h.writes()).toEqual([paste("first"), "\t", paste("second")]);
  await h.paint(composer({ draft: "second" }));
  await vi.advanceTimersByTimeAsync(200);
  await h.paint(composer());
  await second;
});

test("a foreign draft supplies neither a queue key nor erase authority", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const result = expect(
    h.session.sendPrompt("wanted", { inputTarget: "unchecked" }),
  ).rejects.toMatchObject({ code: "wait_timeout", details: { dispatchStage: "paste" } });
  void result.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "foreign" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(5_000);
  await result;
  expect(h.writes()).toEqual([paste("wanted")]);

  const successor = expect(
    h.session.sendPrompt("next", { inputTarget: "unchecked" }),
  ).rejects.toMatchObject({ code: "wait_timeout", details: { dispatchStage: "none" } });
  void successor.catch(() => {});
  await vi.advanceTimersByTimeAsync(15_100);
  await successor;
  expect(h.writes()).toEqual([paste("wanted")]);
});

test("a fresh large-paste chip can prove the full draft", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const text = `${"🎈".repeat(1_000)}\r\n`;
  const send = h.session.sendPrompt(text, { inputTarget: "unchecked" });
  void send.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "[Pasted Content 2002 chars]" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(text)]);
  await h.paint(composer({ draft: "[Pasted Content 1001 chars]" }));
  await vi.advanceTimersByTimeAsync(50);
  expect(h.writes()).toEqual([paste(text), "\t"]);
  await h.paint(composer());
  await send;
});

test("a late queued turn cannot take a younger Enter's owner or receipt", async () => {
  const h = await startWorkingSession("0.179.0");
  const { session } = h;
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected the Codex adapter");
  const receipts: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => receipts.push(event));
  const submit = (prompt: string, turn_id: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      cwd: h.cwd,
      session_id: "codex-1",
      hook_event_name: "UserPromptSubmit",
      turn_id,
      prompt,
    });
  await h.paint(composer());
  const queued = session.sendPrompt("queued", { inputTarget: "unchecked", sendId: "queue" });
  void queued.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "queued" }));
  await vi.advanceTimersByTimeAsync(200);
  await h.paint(composer());
  await queued;
  await h.paint("\u001b[2J\u001b[H› Ask Codex to do anything");
  const next = session.sendPrompt("next", { inputTarget: "unchecked", sendId: "next" });
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(200);
  await next;
  expect(h.writes()).toEqual([paste("queued"), "\t", paste("next"), "\r"]);
  session.observeVerifiedBoundary({ phase: "start", type: "task_started", turnId: "queued-turn" });
  expect(session.resolvePermissionOwner("queued-turn")).toBeUndefined();
  await submit("queued", "queued-turn");
  expect(session.resolvePermissionOwner("queued-turn")).toBeUndefined();
  await submit("next", "next-turn");
  expect(receipts).toMatchObject([
    { sendId: "queue", outcome: "unconfirmed", reason: "untracked" },
    { sendId: "next", outcome: "delivered", turnId: "next-turn" },
  ]);
});
