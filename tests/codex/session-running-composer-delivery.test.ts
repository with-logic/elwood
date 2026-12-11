/** Replay the titled working composer and draft queue hint recorded on Codex 0.175.0 (C-API-37). */
import { expect, test, vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { paste, unknown } from "./backstop-harness.ts";
import { composer, startWorkingSession } from "./working-composer-fixture.ts";

const approval = [
  "Would you like to run the following command?",
  "  $ touch example.txt",
  "› 1. Yes, proceed",
  "  2. No, and tell Codex what to do differently",
];

test("C-API-37 submits three messages in order on a working Codex composer", async () => {
  const { session, paint, writes } = await startWorkingSession();
  await paint(composer());
  expect(session.status).toBe("running");
  const first = session.sendGuidance("first");
  const second = session.sendGuidance("second");
  const third = session.sendGuidance("third");
  void Promise.all([first, second, third]).catch(() => {});

  await vi.advanceTimersByTimeAsync(1);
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
  const sending = session.sendGuidance("held");
  const settled = vi.fn();
  void sending.then(settled, settled);
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual([]);
  expect(settled).not.toHaveBeenCalled();
  await paint(composer());
  await vi.advanceTimersByTimeAsync(200);
  await sending;
  expect(writes()).toEqual([paste("held"), "\r"]);
});
