/** A failed Tab never associates the queued text with a later successful Enter (C-API-73). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { composerClearKeys } from "../../src/core/input/constants.ts";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { capturedComposer as composer, startWorkingSession } from "./working-composer-fixture.ts";

test("cancelling an ignored Tab leaves the same text eligible for a later Enter", async () => {
  const h = await startWorkingSession("0.179.0");
  const { session } = h;
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected the Codex adapter");
  const receipts: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => receipts.push(event));
  await h.paint(composer());

  const cancel = new AbortController();
  const failed = expect(
    session.sendPrompt("again", {
      inputTarget: "unchecked",
      sendId: "failed",
      signal: cancel.signal,
    }),
  ).rejects.toMatchObject({ code: "submission_aborted" });
  void failed.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "again" }));
  await vi.advanceTimersByTimeAsync(150);
  await h.paint(composer({ draft: "again" }));
  cancel.abort();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual([paste("again"), "\t", composerClearKeys]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(100);
  await failed;

  await h.paint(codexTty(codexSmallComposer));
  const next = session.sendPrompt("again", { inputTarget: "unchecked", sendId: "next" });
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "again", queueHint: false }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toHaveLength(5);
  await next;
  expect(h.writes()).toEqual([paste("again"), "\t", composerClearKeys, paste("again"), "\r"]);
  session.observeVerifiedBoundary({ phase: "start", type: "task_started", turnId: "next-turn" });
  expect(session.resolvePermissionOwner("next-turn")).toBeDefined();
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    cwd: h.cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    turn_id: "next-turn",
    prompt: "again",
  });
  expect(receipts).toMatchObject([{ sendId: "next", outcome: "delivered", turnId: "next-turn" }]);
});
