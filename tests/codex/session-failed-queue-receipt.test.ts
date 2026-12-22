/** A failed Tab never associates the queued text with a later successful Enter (C-API-73). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { composerClearKeys } from "../../src/core/input/constants.ts";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { capturedComposer as composer, startWorkingSession } from "./working-composer-fixture.ts";

test.each([
  "cancel",
  "caller clear",
  "caller erase",
  "foreign clear",
  "verified",
])("%s preserves ownership boundaries for a later same-text Enter", async (kind) => {
  const h = await startWorkingSession("0.179.0");
  const { session } = h;
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected the Codex adapter");
  const receipts: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => receipts.push(event));
  await h.paint(composer());

  const cancel = new AbortController();
  const failed = expect(
    session.sendPrompt("again", {
      ...(kind === "verified" ? {} : { inputTarget: "unchecked" }),
      sendId: "failed",
      signal: cancel.signal,
    }),
  ).rejects.toMatchObject({ code: kind === "cancel" ? "submission_aborted" : "wait_timeout" });
  void failed.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "again" }));
  await vi.advanceTimersByTimeAsync(150);
  await h.paint(composer({ draft: "again" }));
  if (kind === "cancel") cancel.abort();
  else await vi.advanceTimersByTimeAsync(15_200);
  const caller = kind === "caller clear" || kind === "caller erase" || kind === "foreign clear";
  const clear = kind === "caller erase" ? "\u0015" : composerClearKeys;
  const firstWrites = [paste("again"), "\t"];
  if (caller) {
    firstWrites.push("\t");
    expect(h.writes()).toEqual(firstWrites);
    if (kind === "foreign clear") await h.paint(composer({ draft: "other" }));
    await session.sendKeys(clear);
  }
  firstWrites.push(clear);
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual(firstWrites);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(100);
  await failed;

  await h.paint(codexTty(codexSmallComposer));
  const next = session.sendPrompt("again", { inputTarget: "unchecked", sendId: "next" });
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "again", queueHint: false }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toHaveLength(firstWrites.length + 2);
  await next;
  expect(h.writes()).toEqual([...firstWrites, paste("again"), "\r"]);
  session.observeVerifiedBoundary({ phase: "start", type: "task_started", turnId: "next-turn" });
  expect(session.resolvePermissionOwner("next-turn") !== undefined).toBe(kind !== "foreign clear");
  const hook = {
    cwd: h.cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit" as const,
    turn_id: "next-turn",
    prompt: "again",
  };
  if (caller) {
    // Raw input disables API attribution, independently of retiring the old Tab intent.
    expect(session.observePromptSubmit(hook)).toBe(
      kind === "foreign clear" ? "queued" : "ordinary",
    );
    expect(receipts).toMatchObject([{ sendId: "next", outcome: "unconfirmed" }]);
  } else {
    await ptys[0]!.dispatchHook(session.elwoodSessionId, hook);
    expect(receipts).toMatchObject([{ sendId: "next", outcome: "delivered", turnId: "next-turn" }]);
  }
});
