/** A working Codex 0.179 composer with and without the native pending list (C-API-73). */
import { expect, test, vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { paste } from "./backstop-harness.ts";
import { startWorkingSession } from "./working-composer-fixture.ts";

function frame(panel: boolean, draft?: string, queueHint = draft !== undefined) {
  const header = panel
    ? [
        "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)",
        "  ↳ <queued message>",
        "    <continuation>",
        "    <continuation>",
      ]
    : ["  └ Tip: Start a message with / to autocomplete slash commands."];
  const rule = "─".repeat(100);
  const rows = [
    "• Working (5m 12s • esc to interrupt)",
    ...header,
    rule,
    `› ${draft ?? "Ask Codex to do anything"}`,
    rule,
    "  GPT-6.3-Astra high · /project · Review cleanup",
    queueHint
      ? "  tab to queue message · esc to interrupt"
      : "  ← for agents · ? for shortcuts      ⚠ 3 warnings · f2 to view",
  ];
  return nativeFrameOutput({
    text: rows.join("\n"),
    cursorY: 2 + header.length,
    cursorX: 2 + (draft?.length ?? 0),
    title: "⠋ Review cleanup | project",
    visible: true,
  });
}

test("working Codex releases the paste slot with and without the native pending panel", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(frame(false));
  const send = (text: string) => h.session.sendPrompt(text, { inputTarget: "unchecked" });
  const first = send("first");
  const second = send("second");
  void Promise.all([first, second]).catch(() => {});
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("first")]);
  await h.paint(frame(false));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("first")]);
  await h.paint(frame(false, "first"));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("first"), "\t"]);

  await h.paint(frame(true));
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual([paste("first"), "\t", paste("second")]);
  await first;

  await h.paint(frame(true, "second"));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("first"), "\t", paste("second"), "\t"]);
  await h.paint(frame(false));
  await vi.advanceTimersByTimeAsync(100);
  const third = send("third");
  void third.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  expect(h.writes()).toEqual([paste("first"), "\t", paste("second"), "\t", paste("third")]);
  await second;
  await h.paint(frame(false, "third"));
  await vi.advanceTimersByTimeAsync(200);
  await h.paint(frame(false));
  await third;
});

test("a verified legacy working draft without the queue hint still uses Enter", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(frame(false));
  const sent = h.session.sendPrompt("legacy", { inputTarget: "unchecked" });
  void sent.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(frame(false, "legacy", false));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("legacy"), "\r"]);
  await sent;
});

test("a short scalar count cannot authenticate a large-paste chip", async () => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(frame(false));
  const text = "🎈".repeat(600);
  const result = expect(
    h.session.sendPrompt(text, { inputTarget: "unchecked" }),
  ).rejects.toMatchObject({ code: "wait_timeout", details: { dispatchStage: "paste" } });
  void result.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(frame(false, "[Pasted Content 600 chars]"));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(text)]);
  await vi.advanceTimersByTimeAsync(5_000);
  await result;
  expect(h.writes()).toEqual([paste(text)]);
});
