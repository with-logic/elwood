/** Pending UI can revoke a Tab retry even when a later repaint removes it (C-API-73). */
import { expect, test, vi } from "vitest";
import { nativePendingPanelIdentity } from "../../src/codex/questions/native-pending.ts";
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
    nativePendingPanelIdentity([
      "◦ Working (2s • esc to interrupt)",
      "",
      "› A retained multiline draft",
      "  • Messages to be submitted after next tool call (press esc to interrupt and send immediately)",
      "    ↳ a quoted example",
    ]),
  ).toBeUndefined();
});

test("C-API-73 a bounded pending panel can end on the final visible row", () => {
  const rows = [
    "◦ Working (2s • esc to interrupt)",
    "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)",
    "  ↳ retained",
  ];
  const identity = nativePendingPanelIdentity(rows);
  expect(identity).toBeTypeOf("string");
  expect(nativePendingPanelIdentity([...rows, "", "› draft"])).toBe(identity);
});

test.each([
  "first redraw",
  "partial erase",
  "unchanged sync",
  "incomplete sync",
  "pending header only",
  "pending item only",
  "reappearance",
  "coalesced reappearance",
  "parked sync reappearance",
  "parked coalesced reappearance",
  "updated item",
] as const)("C-API-73 retries only without new pending evidence after %s", async (transition) => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer({ pending: "already queued" }));
  const send = h.session.sendPrompt("retained", { inputTarget: "unchecked" });
  void send.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "retained", pending: "already queued" }));
  await vi.advanceTimersByTimeAsync(149);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  const retained = composer({ draft: "retained" });
  const oldPanel = composer({ draft: "retained", pending: "already queued" });
  const sync = (frame: string) => `\x1b[?2026h${frame}\x1b[?2026l`;
  const parked = `${retained}\x1b[1;1H\x1b[?25l`;
  if (transition === "partial erase") await h.draw(`\x1b[0J${retained}`);
  else if (transition === "unchanged sync") await h.draw(sync(oldPanel));
  else if (transition === "incomplete sync")
    await h.draw(sync("\x1b[2J") + sync(oldPanel) + sync(retained));
  else if (transition === "pending header only" || transition === "pending item only") {
    const { xterm } = h.session.terminal;
    const buffer = xterm.buffer.active;
    const prefix = transition === "pending header only" ? "  ↳ " : "• Messages to be submitted";
    const row = Array.from({ length: xterm.rows }, (_, index) => index).find((index) =>
      buffer
        .getLine(buffer.baseY + index)
        ?.translateToString(true)
        .startsWith(prefix),
    );
    expect(row).toBeDefined();
    await h.draw(sync(`\x1b[${row! + 1};1H\x1b[2K\x1b[1;1H\x1b[?25l`));
    await h.draw(sync(oldPanel) + sync(retained));
  } else if (transition === "reappearance") {
    await h.paint(retained);
    await h.paint(oldPanel);
  } else if (transition === "coalesced reappearance") {
    await h.draw(retained + oldPanel + retained);
  } else if (transition === "parked sync reappearance") {
    await h.draw(sync(parked) + sync(oldPanel) + sync(retained));
  } else if (transition === "parked coalesced reappearance") {
    await h.draw(parked + oldPanel + retained);
  } else if (transition === "updated item") {
    const buffer = h.session.terminal.xterm.buffer.active;
    const row = Array.from({ length: h.session.terminal.size.rows }, (_, index) => index).find(
      (index) =>
        buffer
          .getLine(buffer.baseY + index)
          ?.translateToString(true)
          .trim() === "↳ already queued",
    );
    expect(row).toBeDefined();
    await h.draw(`\x1b[${row! + 1};1H\x1b[2K  ↳ retained${retained}`);
  } else await h.paint(retained);
  await vi.advanceTimersByTimeAsync(5_100);
  const retry = !transition.endsWith("reappearance") && transition !== "updated item";
  expect(h.writes()).toEqual([paste("retained"), "\t", ...(retry ? ["\t"] : [])]);
  await h.paint(composer());
  await send;
});

test("C-API-73 a host repaint revokes authority from the original native Tab", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const send = h.session.sendPrompt("retained", { inputTarget: "unchecked" });
  void send.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  const retained = composer({ draft: "retained" });
  await h.paint(retained);
  await vi.advanceTimersByTimeAsync(149);
  const hostPaint = h.session.terminal.writeOutput("Host repaint");
  await vi.advanceTimersByTimeAsync(50);
  await hostPaint;
  await h.paint(retained);
  await vi.advanceTimersByTimeAsync(5_100);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  await h.paint(composer());
  await send;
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
