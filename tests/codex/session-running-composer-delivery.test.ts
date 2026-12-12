/** Replay the titled working composer and draft queue hint recorded on Codex 0.175.0 (C-API-37). */
import { expect, test, vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, unknown } from "./backstop-harness.ts";
import { capturedComposer as composer, startWorkingSession } from "./working-composer-fixture.ts";

const approval = [
  "Would you like to run the following command?",
  "  $ touch example.txt",
  "› 1. Yes, proceed",
  "  2. No, and tell Codex what to do differently",
  "Press enter to confirm or esc to cancel",
];

test.each([
  ["C-API-37", "sendGuidance"],
  ["C-API-19 C-API-35", "sendMessage"],
] as const)("%s %s sends three messages in order on a working Codex composer", async (_criterion, sendMethod) => {
  const { session, paint, writes, warnings } = await startWorkingSession();
  await paint(composer());
  expect(session.status).toBe("running");
  const first = session[sendMethod]("first");
  const second = session[sendMethod]("second");
  const third = session[sendMethod]("third");
  void Promise.all([first, second, third]).catch(() => {});

  await vi.advanceTimersByTimeAsync(1);
  expect(writes()).toEqual([paste("first")]);
  await paint(composer());
  await vi.advanceTimersByTimeAsync(300);
  expect(writes()).toEqual([paste("first")]);
  await paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(150);
  await first;

  await paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  expect(writes()).toEqual([paste("first"), "\r", paste("second")]);
  await paint(composer({ draft: "second" }));
  await vi.advanceTimersByTimeAsync(150);
  await second;

  await paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r", paste("third")]);
  await paint(composer({ draft: "third" }));
  await vi.advanceTimersByTimeAsync(150);
  await third;
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r", paste("third"), "\r"]);
  expect(warnings).not.toContainEqual(
    expect.objectContaining({ code: "screen_unrecognized", check: "composer_footer" }),
  );
});

test("C-API-76 warns once for an unfamiliar informational footer row and delivers", async () => {
  const { session, paint, writes, warnings } = await startWorkingSession();
  await paint(composer({ additionalFooterRow: "  Native context window at 22%" }));
  const sending = session.sendGuidance("message");
  void sending.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  expect(writes()).toEqual([paste("message")]);
  await paint(
    composer({ draft: "message", additionalFooterRow: "  Different informational footer" }),
  );
  await vi.advanceTimersByTimeAsync(150);
  await sending;
  expect(writes()).toEqual([paste("message"), "\r"]);
  expect(warnings.filter(({ code }) => code === "screen_unrecognized")).toEqual([
    {
      elwoodSessionId: session.elwoodSessionId,
      agent: "codex",
      source: "terminal",
      severity: "warning",
      code: "screen_unrecognized",
      raw: "screen_unrecognized",
      check: "composer_footer",
      message: "Codex showed an unfamiliar row in its verified input composer footer.",
    },
  ]);
});

test.each([
  [
    "unrecognized screen",
    nativeFrameOutput({ text: unknown, title: "⠋ codex", cursorX: 2, cursorY: 2, visible: true }),
  ],
  [
    "approval",
    nativeFrameOutput({
      text: approval.join("\n"),
      title: "⠋ codex",
      cursorX: 2,
      cursorY: 2,
      visible: true,
    }),
  ],
  [
    "unknown key prompt under retained chrome",
    composer({ additionalFooterRow: "  Press Enter to continue" }),
  ],
])("C-API-76 the working composer exception keeps writes out of a %s", async (_name, screen) => {
  const { session, paint, writes } = await startWorkingSession();
  await paint(composer());
  await paint(screen);
  const sending = session.sendMessage("held");
  const settled = vi.fn();
  void sending.then(settled, settled);
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual([]);
  expect(settled).not.toHaveBeenCalled();
  await paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  await paint(composer({ draft: "held" }));
  await vi.advanceTimersByTimeAsync(150);
  await sending;
  expect(writes()).toEqual([paste("held"), "\r"]);
});

test.each([
  ["ASCII", "x".repeat(97)],
  ["two-column characters", `${"界".repeat(48)}x`],
] as const)("C-API-56 a full-width working draft can wrap its caret (%s)", async (_kind, fullWidth) => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const first = h.session.sendMessage(fullWidth);
  const next = h.session.sendMessage("next");
  void first.catch(() => {});
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "short", wrappedCaret: true }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(fullWidth)]);
  await h.paint(
    composer({ draft: fullWidth, wrappedCaret: true }).replace(
      "tab to queue message · esc to interrupt",
      "← for agents · ? for shortcuts",
    ),
  );
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(fullWidth)]);
  await h.paint(composer({ draft: fullWidth, wrappedCaret: true }));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(fullWidth), "\r"]);
  await first;
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  await h.paint(composer({ draft: "next" }));
  await vi.advanceTimersByTimeAsync(150);
  await next;
  expect(h.writes()).toEqual([paste(fullWidth), "\r", paste("next"), "\r"]);
});

test.each([
  ["recognized", "", 0],
  ["extended", "  Native context window at 22%", 1],
] as const)("C-API-37 Escape followed by a titled idle composer releases held input (%s footer)", async (_kind, informationalRow, count) => {
  const h = await startWorkingSession();
  await h.paint(
    nativeFrameOutput({
      text: approval.join("\n"),
      title: "[ ! ] Action Required | Create disposable probe file | project",
      cursorX: 2,
      cursorY: 2,
      visible: false,
    }),
  );
  const sending = h.session.sendGuidance("held");
  void sending.catch(() => {});
  await vi.advanceTimersByTimeAsync(500);
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);

  await h.session.sendKeys("\x1b");
  const dismissed = capturedFrame("codex-0.175.0/composer/approval-cancel-no-commentary")
    .trimEnd()
    .replace("  ← for agents", `${informationalRow}\n  ← for agents`);
  await h.paint(
    nativeFrameOutput({
      text: dismissed,
      title: "Create disposable probe file | project",
      cursorX: 2,
      cursorY: dismissed.split("\n").findLastIndex((row) => row.startsWith("› ")),
      visible: true,
    }),
  );
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual(["\x1b", paste("held"), "\r"]);
  await sending;
  expect(
    h.warnings.filter(
      (warning) => warning.code === "screen_unrecognized" && warning.check === "composer_footer",
    ),
  ).toHaveLength(count);
});
