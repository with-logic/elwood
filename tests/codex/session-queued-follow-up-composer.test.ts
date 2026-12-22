/** The native queued-message list leaves a working composer writable (C-API-73). */
import { expect, test, vi } from "vitest";
import { queuedMessageList } from "../../src/codex/questions/native-pending.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { paste } from "./backstop-harness.ts";
import { dispatchStop, ptys } from "./helpers.ts";
import {
  composer as idle,
  startWorkingSession,
  capturedComposer as working,
} from "./working-composer-fixture.ts";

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
  await paint(pendingFrame({ hint: false }));
  await vi.advanceTimersByTimeAsync(250);
  expect(writes()).toEqual([paste("Queued handoff"), "\t"]);
  await paint(pendingFrame());
  await vi.advanceTimersByTimeAsync(250);
  expect(writes()).toEqual([paste("Queued handoff"), "\t", paste("Next handoff")]);
  await first;
  await paint(working({ draft: "Next handoff" }));
  await vi.advanceTimersByTimeAsync(150);
  await paint(working());
  await next;
});

function pendingFrame({
  draft,
  hint = true,
  panels = "both",
}: {
  draft?: string;
  hint?: boolean;
  panels?: "both" | "next tool" | "follow-up";
} = {}) {
  const rule = "─".repeat(100);
  const continuation = panels === "both" ? "    Question 1/2 (1 unanswered)" : "    …";
  const item = ["  ↳ Queued handoff", " ", continuation];
  const rows = [
    "• Working (9m 55s • esc to interrupt)",
    " ",
    ...(panels === "follow-up"
      ? []
      : [
          "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)",
          "  ↳ Queued handoff",
          "    …",
          " ",
        ]),
    ...(panels === "next tool"
      ? []
      : [
          "• Queued follow-up inputs",
          ...item,
          hint ? "    ⇧← edit last queued message" : " ",
          " ",
        ]),
    rule,
    `› ${draft ?? "Ask Codex to do anything"}`,
    rule,
    "  GPT-6.3-Astra high · /project · Inspect selected conversation log · Main [default]",
    draft ? "  tab to queue message · esc to interrupt" : "  ← for agents · ? for shortcuts",
  ];
  return nativeFrameOutput({
    text: rows.join("\n"),
    title: "⠋ Inspect selected conversation log | project",
    cursorX: 2 + (draft?.length ?? 0),
    cursorY: rows.findIndex((row) => row.startsWith("› ")),
    visible: true,
  });
}

test.each([
  "incomplete",
  "new",
  "same text in a different list",
])("C-API-73 retained recovery distinguishes %s follow-up chrome", async (change) => {
  const { session, paint, draw, writes } = await startWorkingSession("0.179.0");
  const text = "Retained handoff";
  const before = change === "incomplete" ? "both" : "next tool";
  await paint(change === "new" ? working() : pendingFrame({ panels: before }));
  const send = session.sendPrompt(text, { inputTarget: "unchecked" });
  const timeout = expect(send).rejects.toMatchObject({
    code: "wait_timeout",
    details: { dispatchStage: "submitted" },
  });
  void timeout.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await paint(
    change === "new" ? working({ draft: text }) : pendingFrame({ draft: text, panels: before }),
  );
  await vi.advanceTimersByTimeAsync(149);
  await vi.advanceTimersByTimeAsync(16_250);
  await timeout;
  const original = [paste(text), "\t"];
  expect(writes()).toEqual(original);

  if (change === "incomplete") {
    const sync = (frame: string) => `\x1b[?2026h${frame}\x1b[?2026l`;
    await draw(
      sync(pendingFrame({ draft: text, hint: false })) + sync(pendingFrame({ draft: text })),
    );
  } else {
    await paint(pendingFrame({ draft: text, panels: "follow-up" }));
  }
  await paint(idle({ working: false, draft: text }));
  expect(writes()).toEqual(original);
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  await vi.advanceTimersByTimeAsync(700);
  expect(writes()).toEqual(change === "incomplete" ? [...original, "\r"] : original);
});

test("C-API-73 question chrome inside the follow-up region cannot prove it is a messages list", () => {
  expect(
    queuedMessageList(
      [
        "• Working (9m 55s • esc to interrupt)",
        "• Queued follow-up inputs",
        "  ↳ Prior handoff",
        "Question 1/2 (1 unanswered)",
        "    ⇧← edit last queued message",
        "› Ask Codex to do anything",
      ],
      100,
    ),
  ).toBeUndefined();
});

test("C-API-73 an incomplete composer rule leaves the follow-up list unverified", () => {
  expect(
    queuedMessageList(
      [
        "• Working (9m 55s • esc to interrupt)",
        "• Queued follow-up inputs",
        "  ↳ Prior handoff",
        "    ⇧← edit last queued message",
        "─".repeat(99),
        "› Ask Codex to do anything",
      ],
      100,
    ),
  ).toBeUndefined();
});
