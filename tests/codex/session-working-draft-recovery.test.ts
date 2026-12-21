/** Recover an owned working draft after an ignored Codex Tab (C-API-73). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, dispatchStop, ptys } from "./helpers.ts";
import { capturedComposer as composer, startWorkingSession } from "./working-composer-fixture.ts";

test("C-API-73 an unchecked working draft gets one recovery Tab after a swallowed Tab", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const receipts: ElwoodDeliveryEvent[] = [];
  h.session.on("delivery", (event) => receipts.push(event));
  const first = h.session.sendPrompt("retained", { inputTarget: "unchecked", sendId: "retained" });
  const next = h.session.sendPrompt("successor", { inputTarget: "unchecked" });
  void Promise.all([first, next]).catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "retained" }));
  await vi.advanceTimersByTimeAsync(149);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  await h.paint(composer({ draft: "retained" }));
  await vi.advanceTimersByTimeAsync(4_999);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  await vi.advanceTimersByTimeAsync(101);
  expect(h.writes()).toEqual([paste("retained"), "\t", "\t"]);
  await h.paint(composer({ draft: "retained" }));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("retained"), "\t", "\t"]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  await first;
  expect(h.writes()).toEqual([paste("retained"), "\t", "\t", paste("successor")]);
  await h.paint(composer({ draft: "successor" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes().at(-1)).toBe("\t");
  await h.paint(composer());
  await next;
  expect(receipts).toEqual([
    expect.objectContaining({ sendId: "retained", outcome: "unconfirmed", reason: "untracked" }),
  ]);
});

test.each([
  "cached paint",
  "no Tab shortcut",
  "native pending messages",
  "caller input",
  "native submit",
  "verified boundary",
  "interrupt",
  "replacement",
] as const)("C-API-73 working draft recovery withholds Tab after %s", async (state) => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const send = h.session.sendPrompt("retained", { inputTarget: "unchecked" });
  void send.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "retained" }));
  await vi.advanceTimersByTimeAsync(149);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  if (state === "caller input") await h.session.sendKeys("x");
  if (state === "verified boundary") {
    expect(h.session).toBeInstanceOf(CodexSessionImpl);
    (h.session as CodexSessionImpl).observeVerifiedBoundary({
      phase: "start",
      type: "task_started",
      turnId: "different-turn",
    });
  }
  const interrupted =
    state === "interrupt" ? h.session.interrupt({ timeoutMs: 10_000 }) : undefined;
  void interrupted?.catch(() => undefined);
  if (state === "native submit")
    await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
      cwd: h.cwd,
      session_id: "codex-1",
      hook_event_name: "UserPromptSubmit",
      prompt: "retained",
      turn_id: "anchor-turn",
    });
  if (state !== "cached paint")
    await h.paint(
      composer({
        draft: state === "replacement" ? "different" : "retained",
        queueHint: state !== "no Tab shortcut",
        ...(state === "native pending messages" ? { pending: "retained" } : {}),
      }),
    );
  await vi.advanceTimersByTimeAsync(5_100);
  const handoff = state === "caller input" ? ["x"] : state === "interrupt" ? ["\x1b"] : [];
  expect(h.writes()).toEqual([paste("retained"), "\t", ...handoff]);
  if (interrupted) {
    await dispatchStop(ptys[0]!, h.session, "anchor-turn");
    await interrupted;
  }
  await h.paint(composer());
  await send;
});

test("C-API-73 a failed retry write leaves the original Tab awaiting native clearance", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const send = h.session.sendPrompt("retained", { inputTarget: "unchecked" });
  const settled = vi.fn();
  void send.then(settled, settled);
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "retained" }));
  await vi.advanceTimersByTimeAsync(149);
  await h.paint(composer({ draft: "retained" }));
  const pty = ptys[0]!;
  vi.spyOn(pty, "write").mockImplementationOnce(() => {
    throw new Error("fixture write failed");
  });
  await vi.advanceTimersByTimeAsync(5_100);
  expect(h.warnings).toContainEqual(expect.objectContaining({ code: "paste_recovery_failed" }));
  await h.paint(composer({ draft: "retained" }));
  expect(settled).not.toHaveBeenCalled();
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  await h.paint(composer());
  await send;
});

test.each([
  100, 5_100,
])("C-API-73 a pending list that drains in %dms still revokes Tab retry", async (pendingMs) => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const first = h.session.sendPrompt("retained", { inputTarget: "unchecked" });
  const next = h.session.sendPrompt("later", { inputTarget: "unchecked" });
  void Promise.all([first, next]).catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "retained" }));
  await vi.advanceTimersByTimeAsync(149);
  await h.paint(composer({ draft: "retained", pending: "retained" }));
  await vi.advanceTimersByTimeAsync(pendingMs);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  await h.paint(composer({ draft: "retained" }));
  await vi.advanceTimersByTimeAsync(5_100);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  await first;
  expect(h.writes()).toEqual([paste("retained"), "\t", paste("later")]);
  await h.paint(composer({ draft: "later" }));
  await vi.advanceTimersByTimeAsync(200);
  await h.paint(composer());
  await next;
});

test.each([
  "unidentified turn",
  "forced send",
] as const)("C-API-73 a working draft stays held without retry authority on %s", async (kind) => {
  const h =
    kind === "forced send"
      ? await startWorkingSession("0.179.0")
      : await start({ initialSize: { cols: 100, rows: 40 } }, { version: "0.179.0" });
  if (kind === "unidentified turn") await becomeReady(h.session.elwoodSessionId, h.cwd);
  await h.paint(composer());
  const send = h.session.sendPrompt("retained", {
    inputTarget: kind === "forced send" ? "force" : "unchecked",
  });
  const next = h.session.sendPrompt("later", { inputTarget: "unchecked" });
  void Promise.all([send, next]).catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "retained" }));
  await vi.advanceTimersByTimeAsync(149);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  await h.paint(composer({ draft: "retained" }));
  await vi.advanceTimersByTimeAsync(5_100);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  await h.paint(composer());
  await send;
  await vi.advanceTimersByTimeAsync(50);
  expect(h.writes()).toEqual([paste("retained"), "\t", paste("later")]);
  await h.paint(composer({ draft: "later" }));
  await vi.advanceTimersByTimeAsync(200);
  await h.paint(composer());
  await next;
});

test("C-API-73 a half-drawn pending list does not revoke a later proven Tab retry", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer());
  const send = h.session.sendPrompt("retained", { inputTarget: "unchecked" });
  void send.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "retained" }));
  await vi.advanceTimersByTimeAsync(149);
  await h.paint(`\x1b[?2026h${composer({ draft: "retained", pending: "retained" })}`);
  await vi.advanceTimersByTimeAsync(5_100);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);
  await h.paint(`${composer({ draft: "retained" })}\x1b[?2026l`);
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("retained"), "\t", "\t"]);
  await h.paint(composer());
  await send;
});
