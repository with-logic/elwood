/** Ambiguous queued echoes cannot authorize a younger physical Enter (C-API-73). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { capturedComposer as composer, startWorkingSession } from "./working-composer-fixture.ts";

test.each([
  false,
  true,
])("duplicate or caller-edited Tab echoes cannot claim a younger Enter (edited: %s)", async (edited) => {
  const h = await startWorkingSession("0.179.0");
  const { session } = h;
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected the Codex adapter");
  const receipts: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => receipts.push(event));
  await h.paint(composer());
  const queued = session.sendPrompt("message", { inputTarget: "unchecked", sendId: "first" });
  void queued.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "message" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("message"), "\t"]);
  if (edited) {
    await session.sendKeys("x");
    await h.paint(composer({ draft: "messagex" }));
  }
  await h.paint(composer());
  await queued;

  await h.paint(codexTty(codexSmallComposer));
  const text = edited ? "messagex" : "message";
  const next = session.sendPrompt(text, { inputTarget: "unchecked", sendId: "next" });
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: text, queueHint: false }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes().slice(-2)).toEqual([paste(text), "\r"]);
  await next;

  // With distinct IDs but the same text, the first echo could be the younger Enter.
  for (const turnId of ["younger-turn", "queue-turn"]) {
    session.observeVerifiedBoundary({ phase: "start", type: "task_started", turnId });
    await ptys[0]!.dispatchHook(session.elwoodSessionId, {
      cwd: h.cwd,
      session_id: "codex-1",
      hook_event_name: "UserPromptSubmit",
      turn_id: turnId,
      prompt: text,
    });
    expect(session.resolvePermissionOwner(turnId)).toBeUndefined();
  }
  expect(receipts).not.toContainEqual(expect.objectContaining({ outcome: "delivered" }));
});

test.each([
  false,
  true,
])("queue edits do not classify unrelated later Enters as queued (edited before clearance: %s)", async (beforeClearance) => {
  const h = await startWorkingSession("0.179.0");
  const { session } = h;
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected the Codex adapter");
  const submit = (prompt: string, turn_id: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      cwd: h.cwd,
      session_id: "codex-1",
      hook_event_name: "UserPromptSubmit",
      turn_id,
      prompt,
    });
  await h.paint(composer());
  const queued = session.sendPrompt("message", { inputTarget: "unchecked" });
  void queued.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "message" }));
  await vi.advanceTimersByTimeAsync(200);
  if (beforeClearance) {
    await session.sendKeys("x");
    await h.paint(composer({ draft: "messagex" }));
  }
  await h.paint(composer());
  await queued;
  if (beforeClearance) await submit("messagex", "edited-queue-turn");
  else await session.sendKeys("x");

  await h.paint(codexTty(codexSmallComposer));
  const next = session.sendPrompt("different", { inputTarget: "unchecked" });
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "different", queueHint: false }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes().slice(-2)).toEqual([paste("different"), "\r"]);
  await next;
  session.observeVerifiedBoundary({ phase: "start", type: "task_started", turnId: "next-turn" });
  if (beforeClearance) expect(session.resolvePermissionOwner("next-turn")).toBeDefined();
  await submit("different", "next-turn");
  expect(session.resolvePermissionOwner("next-turn")).toBeDefined();
});

test("a queued submit hook before its rollout start cannot bind a younger Enter", async () => {
  const h = await startWorkingSession("0.179.0");
  const { session } = h;
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected the Codex adapter");
  const submit = (prompt: string, turn_id: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      cwd: h.cwd,
      session_id: "codex-1",
      hook_event_name: "UserPromptSubmit",
      turn_id,
      prompt,
    });
  await h.paint(composer());
  const queued = session.sendPrompt("queued", { inputTarget: "unchecked" });
  void queued.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "queued" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("queued"), "\t"]);
  await h.paint(composer());
  await queued;

  await h.paint(codexTty(codexSmallComposer));
  const next = session.sendPrompt("different", { inputTarget: "unchecked" });
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "different", queueHint: false }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes().slice(-2)).toEqual([paste("different"), "\r"]);
  await next;

  await submit("queued", "queue-turn");
  session.observeVerifiedBoundary({ phase: "start", type: "task_started", turnId: "queue-turn" });
  expect(session.resolvePermissionOwner("queue-turn")).toBeUndefined();
  await submit("queued", "queue-turn");
  await submit("different", "next-turn");
  expect(session.resolvePermissionOwner("next-turn")).toBeDefined();
});
