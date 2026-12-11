/** Replay the titled working composer and draft queue hint recorded on Codex 0.175.0 (C-API-37). */
import { expect, test, vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start, unknown } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

const size = { cols: 100, rows: 40 };
const working = capturedFrame("codex-0.175.0/composer/working-guidance").trimEnd().split("\n");
const cursorY = working.findLastIndex((row) => row.startsWith("› "));
const shortcuts = working.at(-1)!;
const draftHint = "  tab to queue message · esc to interrupt";
const approval = [
  "Would you like to run the following command?",
  "  $ touch example.txt",
  "› 1. Yes, proceed",
  "  2. No, and tell Codex what to do differently",
];

const composer = (draft?: string, extra?: string, hint = draft ? draftHint : shortcuts) => {
  const lines = [...working.slice(0, -1), ...(extra ? [extra] : []), hint];
  if (draft) lines[cursorY] = `› ${draft}`;
  return nativeFrameOutput({
    text: lines.join("\n"),
    title: "⠋ Run shell probe | project",
    cursorX: draft ? draft.length + 2 : 2,
    cursorY,
    visible: true,
  });
};

async function startWorkingSession() {
  const h = await start({ initialSize: size }, { version: "0.175.0" });
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const anchor = h.session.sendPrompt("Run shell probe");
  await vi.advanceTimersByTimeAsync(150);
  await anchor;
  const written = h.writes().length;
  return { ...h, writes: () => h.writes().slice(written) };
}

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
  await paint(composer("first"));
  await vi.advanceTimersByTimeAsync(150);
  await first;

  await paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  expect(writes()).toEqual([paste("first"), "\r", paste("second")]);
  await paint(composer("second"));
  await vi.advanceTimersByTimeAsync(150);
  await second;

  await paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r", paste("third")]);
  await paint(composer("third"));
  await vi.advanceTimersByTimeAsync(150);
  await third;
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r", paste("third"), "\r"]);
});

test.each([
  "staged draft",
  "cached empty composer",
])("C-API-56 a successor waits for a fresh empty composer after a %s", async (beforeEnter) => {
  const { session, paint, draw, writes } = await startWorkingSession();
  await paint(composer());
  const first = session.sendGuidance("first");
  const second = session.sendGuidance("second");
  let settled = false;
  void second.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await vi.advanceTimersByTimeAsync(1);
  expect(writes()).toEqual([paste("first")]);
  if (beforeEnter === "staged draft") await paint(composer("first"));
  await vi.advanceTimersByTimeAsync(150);
  await first;

  await draw("\x1b]0;⠙ Run shell probe | project\x07");
  await vi.advanceTimersByTimeAsync(100);
  expect(writes()).toEqual([paste("first"), "\r"]);
  expect(settled).toBe(false);
  await paint(composer("first"));
  await vi.advanceTimersByTimeAsync(100);
  expect(writes()).toEqual([paste("first"), "\r"]);

  await paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  expect(writes()).toEqual([paste("first"), "\r", paste("second")]);
  await paint(composer("second"));
  await vi.advanceTimersByTimeAsync(150);
  await second;
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r"]);
});

test("C-API-76 warns once for an unfamiliar informational footer row and delivers", async () => {
  const { session, paint, writes, warnings } = await startWorkingSession();
  await paint(composer(undefined, "  Native context window at 22%"));
  const sending = session.sendGuidance("message");
  void sending.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  expect(writes()).toEqual([paste("message")]);
  await paint(composer("message", "  Different informational footer"));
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
  ["unknown key prompt under retained chrome", composer(undefined, "  Press Enter to continue")],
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
