/** The native queued-message list leaves a working composer writable (C-API-73). */
import { expect, test, vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { paste } from "./backstop-harness.ts";
import { startWorkingSession, capturedComposer as working } from "./working-composer-fixture.ts";

test("C-API-73 an empty composer below both native pending lists releases the next prompt", async () => {
  const { session, paint, writes } = await startWorkingSession("0.179.0");
  await paint(working());
  const first = session.sendPrompt("Queued handoff", { inputTarget: "unchecked" });
  const next = session.sendPrompt("Next handoff", { inputTarget: "unchecked" });
  void Promise.all([first, next]).catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await paint(working({ draft: "Queued handoff" }));
  await vi.advanceTimersByTimeAsync(149);
  expect(writes()).toEqual([paste("Queued handoff"), "\t"]);
  const rule = "─".repeat(100);
  await paint(
    nativeFrameOutput({
      text: [
        "• Working (9m 55s • esc to interrupt)",
        " ",
        "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)",
        "  ↳ Older handoff",
        "    …",
        " ",
        "• Queued follow-up inputs",
        "  ↳ Queued handoff",
        "    …",
        "    ⇧← edit last queued message",
        " ",
        rule,
        "› Ask Codex to do anything",
        rule,
        "  GPT-6.3-Astra high · /project · Inspect selected conversation log · Main [default]",
        "  ← for agents · ? for shortcuts",
      ].join("\n"),
      title: "⠋ Inspect selected conversation log | project",
      cursorX: 2,
      cursorY: 12,
      visible: true,
    }),
  );
  await vi.advanceTimersByTimeAsync(250);
  expect(writes()).toEqual([paste("Queued handoff"), "\t", paste("Next handoff")]);
  await first;
  await paint(working({ draft: "Next handoff" }));
  await vi.advanceTimersByTimeAsync(150);
  await paint(working());
  await next;
});
