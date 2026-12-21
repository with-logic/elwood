/** Reproduce the retained queue draft after native completion (C-API-73, §5.7). */
import { expect, test, vi } from "vitest";
import type { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { paste } from "./backstop-harness.ts";
import { dispatchStop, ptys } from "./helpers.ts";
import {
  composer as idle,
  startWorkingSession,
  capturedComposer as working,
} from "./working-composer-fixture.ts";

async function sendQueuedDraft(words = "original", pending?: string) {
  const fixture = await startWorkingSession("0.179.0");
  const { session, paint } = fixture;
  const receipts: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => receipts.push(event));
  await paint(working(pending ? { pending } : {}));
  const first = session.sendPrompt(words, { inputTarget: "unchecked", sendId: "original" });
  const next = session.sendPrompt("successor", { inputTarget: "unchecked" });
  void Promise.all([first, next]).catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await paint(
    working({
      draft: words.length > 1_000 ? "[Pasted Content 1001 chars]" : words,
      ...(pending ? { pending } : {}),
    }),
  );
  await vi.advanceTimersByTimeAsync(149);
  const end = (turn = "anchor-turn") => dispatchStop(ptys[0]!, session, turn);
  const rollout = () => {
    const native = session as CodexSessionImpl;
    native.observeVerifiedBoundary({ phase: "end", type: "task_complete", turnId: "anchor-turn" });
    native.settleVerifiedRollout(() => true);
  };
  return { ...fixture, first, next, end, rollout, receipts };
}

test.each([
  "Stop",
  "rollout",
  "late Stop",
  "late rollout",
  "duplicate Stop",
  "historical start",
])("C-API-73 an owned idle draft gets Enter after its working Tab was swallowed (%s)", async (boundary) => {
  const { session, paint, writes, first, next, end, rollout, receipts } = await sendQueuedDraft();
  expect(writes()).toEqual([paste("original"), "\t"]);
  const idleDraft = idle({ working: false, draft: "original" });
  const late = boundary.startsWith("late");
  if (late) {
    await paint(idleDraft);
    await vi.advanceTimersByTimeAsync(5_100);
    expect(writes()).toEqual([paste("original"), "\t"]);
  }
  if (boundary === "historical start")
    (session as CodexSessionImpl).observeVerifiedBoundary({
      phase: "start",
      type: "task_started",
      turnId: "anchor-turn",
    });
  if (boundary.endsWith("rollout")) rollout();
  else await end();
  if (boundary === "duplicate Stop") await end();
  if (!late) await paint(idleDraft);
  await vi.advanceTimersByTimeAsync(late ? 1 : 5_100);
  expect(writes()).toEqual([paste("original"), "\t", "\r"]);
  await paint(idleDraft);
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual([paste("original"), "\t", "\r"]);
  await paint(idle({ working: false }));
  await first;
  await vi.advanceTimersByTimeAsync(200);
  await next;
  expect(writes()).toEqual([paste("original"), "\t", "\r", paste("successor"), "\r"]);
  expect(receipts).toEqual([
    expect.objectContaining({ sendId: "original", outcome: "unconfirmed", reason: "untracked" }),
  ]);
});

test.each([
  "screen only",
  "wrong turn end",
  "changed text",
  "hidden caret",
  "collapsed text",
  "a literal paste label",
  "caller keys",
  "a pending list that drained",
  "a preexisting pending list",
  "a child Stop",
  "a matching native submit",
  "a matching native submit after Stop",
  "a newer native turn",
] as const)("C-API-73 idle recovery withholds Enter after %s", async (state) => {
  const words =
    state === "collapsed text"
      ? "x".repeat(1_001)
      : state === "a literal paste label"
        ? "[Pasted Content 1001 chars]"
        : "original";
  const { session, cwd, paint, writes, first, next, end } = await sendQueuedDraft(
    words,
    state === "a preexisting pending list" ? "previous" : undefined,
  );
  const keys = [paste(words), "\t"];
  expect(writes()).toEqual(keys);
  if (state === "caller keys") {
    await session.sendKeys("x");
    keys.push("x");
  }
  if (state === "a pending list that drained")
    await paint(working({ draft: words, pending: words }));
  const submit = () =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      cwd,
      session_id: "codex-1",
      hook_event_name: "UserPromptSubmit",
      prompt: words,
      turn_id: "anchor-turn",
    });
  if (state === "a matching native submit") await submit();
  if (state === "a child Stop") {
    await ptys[0]!.dispatchHook(session.elwoodSessionId, {
      cwd,
      session_id: "codex-1",
      hook_event_name: "Stop",
      turn_id: "anchor-turn",
      stop_hook_active: false,
      agent_id: "child",
    });
  } else if (state === "wrong turn end") await end("someone-else");
  else if (state !== "screen only") await end();
  if (state === "a matching native submit after Stop") await submit();
  if (state === "a newer native turn")
    (session as CodexSessionImpl).observeVerifiedBoundary({
      phase: "start",
      type: "task_started",
      turnId: "later-turn",
    });
  const after = idle({
    working: false,
    draft:
      state === "changed text"
        ? "different"
        : state === "collapsed text"
          ? "[Pasted Content 1001 chars]"
          : words,
  });
  await paint(state === "hidden caret" ? after.replace("\x1b[?25h", "\x1b[?25l") : after);
  await vi.advanceTimersByTimeAsync(5_100);
  expect(writes()).toEqual(keys);
  await paint(idle({ working: false }));
  await first;
  await vi.advanceTimersByTimeAsync(200);
  await next;
});

test("C-API-73 an unverified idle caret keeps both timeout stages distinct", async () => {
  const { session, paint, writes, first, next, end } = await sendQueuedDraft();
  const firstFailure = expect(first).rejects.toMatchObject({
    code: "wait_timeout",
    details: { dispatchStage: "submitted" },
  });
  const nextFailure = expect(next).rejects.toMatchObject({
    code: "wait_timeout",
    details: { dispatchStage: "none" },
  });
  await end();
  await paint(idle({ working: false, draft: "original" }).replace("\x1b[?25h", "\x1b[?25l"));
  await vi.advanceTimersByTimeAsync(32_000);
  await Promise.all([firstFailure, nextFailure]);
  expect(writes()).toEqual([paste("original"), "\t"]);
  await session.sendKeys("\r");
  await paint(idle({ working: false }));
  const deliberate = session.sendPrompt("retry", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(200);
  await deliberate;
  expect(writes()).toEqual([paste("original"), "\t", "\r", paste("retry"), "\r"]);
});

test("C-API-73 a Tab retry spends the same recovery budget as an idle Enter", async () => {
  const { paint, writes, first, next, end } = await sendQueuedDraft();
  expect(writes()).toEqual([paste("original"), "\t"]);
  await paint(working({ draft: "original" }));
  await vi.advanceTimersByTimeAsync(5_100);
  expect(writes()).toEqual([paste("original"), "\t", "\t"]);
  await end();
  await paint(idle({ working: false, draft: "original" }));
  await vi.advanceTimersByTimeAsync(5_100);
  expect(writes()).toEqual([paste("original"), "\t", "\t"]);
  await paint(idle({ working: false }));
  await first;
  await vi.advanceTimersByTimeAsync(200);
  await next;
});
