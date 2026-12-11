/** Replay the titled working composer and draft queue hint recorded on Codex 0.175.0 (C-API-37). */
import { expect, test, vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { paste, start, unknown } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

const size = { cols: 100, rows: 40 };
const prompt = "Ask Codex to do anything";
const shortcuts = "  ← for agents · ? for shortcuts";
const draftHint = "  tab to queue message · esc to interrupt";
const history = [
  '› Use the shell tool right now to run exactly sleep 18; printf "PROBE_SHELL_DONE\\n". Wait for it to',
  "  finish, then reply exactly ANCHOR_DONE. Do not use any other tool.",
  "",
];
const approval = [
  "Would you like to run the following command?",
  "  $ touch example.txt",
  "› 1. Yes, proceed",
  "  2. No, and tell Codex what to do differently",
];

const composer = (draft?: string, extra?: string, hint = draft ? draftHint : shortcuts) => {
  const lines = [
    ...history,
    "• Working (5s • esc to interrupt)",
    "",
    `› ${draft ?? prompt}`,
    "",
    "  GPT-6-Luna low · /project",
    "  · Run shell probe",
    ...(extra ? [extra] : []),
    hint,
  ];
  return nativeFrameOutput({
    text: lines.join("\n"),
    title: "⠋ Run shell probe | project",
    cursorX: draft ? draft.length + 2 : 2,
    cursorY: history.length + 2,
    visible: true,
  });
};

async function ready() {
  const h = await start({ initialSize: size }, { version: "0.175.0" });
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const anchor = h.session.sendPrompt("Run shell probe");
  await vi.advanceTimersByTimeAsync(150);
  await anchor;
  const written = h.writes().length;
  return { ...h, writes: () => h.writes().slice(written) };
}

test("C-API-37 submits three messages in order on a working Codex composer", async () => {
  const { session, paint, writes } = await ready();
  await paint(composer());
  expect(session.status).toBe("running");
  const messages = ["first", "second", "third"];
  const sends = messages.map((message) => session.sendGuidance(message));
  void Promise.all(sends).catch(() => {});
  for (const [index, message] of messages.entries()) {
    await vi.advanceTimersByTimeAsync(1);
    expect(writes()).toEqual([
      ...messages.slice(0, index).flatMap((item) => [paste(item), "\r"]),
      paste(message),
    ]);
    await paint(composer(message));
    await vi.advanceTimersByTimeAsync(150);
    await sends[index];
    await paint(composer());
  }
  expect(writes()).toEqual(messages.flatMap((message) => [paste(message), "\r"]));
});

test("C-API-76 warns once for an unfamiliar informational footer row and delivers", async () => {
  const { session, paint, writes, warnings } = await ready();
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
    expect.objectContaining({ check: "composer_footer" }),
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
  const { session, paint, writes } = await ready();
  await paint(composer());
  await paint(screen);
  const sending = session.sendGuidance("held");
  void sending.catch(() => {});
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual([]);
});
