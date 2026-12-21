/** Preserve an older native pending list through a partial repaint (C-API-73). */
import { expect, test, vi } from "vitest";
import { nativePendingPanelFragment } from "../../src/codex/questions/native-pending.ts";
import { paste } from "./backstop-harness.ts";
import { capturedComposer as composer, startWorkingSession } from "./working-composer-fixture.ts";

test.each([
  "• Messages to be submitted after next tool",
  "  call (press esc to interrupt and send",
  "  immediately)",
])("C-API-73 recognizes a surviving wrapped pending header row: %s", (row) => {
  expect(nativePendingPanelFragment([row])).toBe(true);
});

test.each([
  { erased: "header", prefix: "• Messages to be submitted" },
  { erased: "item", prefix: "  ↳ " },
])("C-API-73 retries after the prior pending list loses only its $erased", async ({ prefix }) => {
  const h = await startWorkingSession("0.179.0");
  await h.paint(composer({ pending: "already queued" }));
  const send = h.session.sendPrompt("retained", { inputTarget: "unchecked" });
  void send.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  const retained = composer({ draft: "retained" });
  const oldPanel = composer({ draft: "retained", pending: "already queued" });
  await h.paint(oldPanel);
  await vi.advanceTimersByTimeAsync(149);
  expect(h.writes()).toEqual([paste("retained"), "\t"]);

  const { xterm } = h.session.terminal;
  const buffer = xterm.buffer.active;
  const row = Array.from({ length: xterm.rows }, (_, index) => index).find((index) =>
    buffer
      .getLine(buffer.baseY + index)
      ?.translateToString(true)
      .startsWith(prefix),
  );
  expect(row).toBeDefined();
  const sync = (frame: string) => `\x1b[?2026h${frame}\x1b[?2026l`;
  await h.draw(sync(`\x1b[${row! + 1};1H\x1b[2K\x1b[1;1H\x1b[?25l`));
  await h.draw(sync(oldPanel) + sync(retained));
  await vi.advanceTimersByTimeAsync(5_100);
  expect(h.writes()).toEqual([paste("retained"), "\t", "\t"]);
  await h.paint(composer());
  await send;
});
