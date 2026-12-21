/** Pending UI can revoke a Tab retry even when a later repaint removes it (C-API-73). */
import { expect, test, vi } from "vitest";
import { hasQueuedMessages } from "../../src/codex/questions/native-pending.ts";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { capturedComposer as composer, startWorkingSession } from "./working-composer-fixture.ts";

test.each([
  "coalesced sync",
  "coalesced redraw",
  "already queued redraw",
  "parked caret",
] as const)("C-API-73 a pending list revokes retry across a %s transition", async (transition) => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const send = h.session.sendPrompt("retained", { inputTarget: "unchecked" });
  void send.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  const retained = composer({ draft: "retained" });
  await h.paint(retained);
  await vi.advanceTimersByTimeAsync(149);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  const pending = composer({ draft: "retained", pending: "retained" });
  if (transition === "coalesced sync") {
    const batch = `\x1b[?2026h${pending}\x1b[?2026l\x1b[?2026h${retained}\x1b[?2026l`;
    await h.draw(batch);
  } else if (transition === "coalesced redraw") {
    await h.draw(pending + retained);
  } else if (transition === "already queued redraw") {
    ptys[0]!.emitData(pending);
    const firstPaint = h.session.terminal.settled();
    ptys[0]!.emitData(retained);
    await vi.advanceTimersByTimeAsync(10);
    await firstPaint;
  } else {
    await h.paint(`${pending}\x1b[1;1H\x1b[?25l`);
    await h.paint(retained);
  }
  await vi.advanceTimersByTimeAsync(5_100);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  await h.paint(composer());
  await send;
});

test("C-API-73 a draft quoting the pending-list header is not native queue evidence", () => {
  expect(
    hasQueuedMessages([
      "◦ Working (2s • esc to interrupt)",
      "",
      "› A retained multiline draft",
      "  • Messages to be submitted after next tool call (press esc to interrupt and send immediately)",
      "    ↳ a quoted example",
    ]),
  ).toBe(false);
});

test.each([
  false,
  true,
])("C-API-73 a late queued turn cannot claim a younger Enter (retried: %s)", async (retry) => {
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
  if (retry) {
    await h.paint(composer({ draft: "queued" }));
    await vi.advanceTimersByTimeAsync(5_100);
  }
  await h.paint(composer());
  await queued;
  await h.paint("\u001b[2J\u001b[H› Ask Codex to do anything");
  const next = session.sendPrompt("next", { inputTarget: "unchecked", sendId: "next" });
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(200);
  await next;
  expect(h.writes()).toEqual([
    paste("queued"),
    "\t",
    ...(retry ? ["\t"] : []),
    paste("next"),
    "\r",
  ]);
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
