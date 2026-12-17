/** Codex 0.178.0 renders one space on blank draft rows (PRD §5.3, C-API-76). */
import { expect, test, vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

const initialSize = { cols: 80, rows: 20 };
const rule = "─".repeat(initialSize.cols);
const footer = "  GPT-6-Astra xhigh · /tmp/project";
const idle = "› Ask Codex to do anything";

function frame(rows: readonly string[], below = footer) {
  return nativeFrameOutput({
    text: [rule, ...rows, rule, below].join("\n"),
    cursorY: rows.length,
    cursorX: rows[0] === idle ? 2 : rows.at(-1)!.length,
    visible: true,
    title: "",
  });
}

async function stage(payload: string, method: "sendMessage" | "sendPrompt" = "sendMessage") {
  const h = await start({ initialSize });
  await h.paint(frame([idle]));
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const sent = h.session[method](payload);
  void sent.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  return { ...h, sent };
}

const quoted = "question\n> quoted text. \n\n\n\nWhat happened?";
const shown = ["› question", "  > quoted text.", " ", " ", " ", "  What happened?"];

test("C-API-76 a trailing space before blank lines does not hold Enter", async () => {
  const h = await stage(quoted, "sendPrompt");
  await h.paint(frame(shown));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.sent;

  // Submission releases the paste before Codex repaints. The same frame must now hold.
  const next = h.session.sendPrompt("next");
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(500);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.paint(frame([idle]));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(quoted), "\r", paste("next"), "\r"]);
  await next;
});

test("C-API-76 blank rows require the complete pending text and the native footer", async () => {
  const h = await stage(quoted);
  for (const other of [
    frame(shown.with(0, "› different")),
    frame(shown.with(2, " 1. Yes")),
    frame(shown.with(2, "")),
    frame(shown.with(5, "  What happened")),
    frame([...shown, " "]),
    frame(shown, "  Press Enter to confirm"),
  ]) {
    await h.paint(other);
    await vi.advanceTimersByTimeAsync(300);
    expect(h.writes()).toEqual([paste(quoted)]);
  }
  await h.paint(frame(shown));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.sent;
});

test("C-API-76 Codex can wrap at a word or split a token beside a blank line", async () => {
  const first = "x".repeat(76);
  const second = "y".repeat(77);
  const payload = `start\n${first} wrapped \n\n${second}more\nlast`;
  const h = await stage(payload);
  const rows = ["› start", `  ${first}`, "  wrapped", " ", `  ${second}`, "  more", "  last"];
  await h.paint(frame(rows.with(2, "  changed")));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(payload)]);
  await h.paint(frame(rows));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(payload), "\r"]);
  await h.sent;
});

test("C-API-76 a short row cannot explain an extra line break in a draft", async () => {
  const payload = "short word\n\nlast";
  const h = await stage(payload);
  await h.paint(frame(["› short", "  word", " ", "  last"]));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(payload)]);
  await h.paint(frame(["› short word", " ", "  last"]));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(payload), "\r"]);
  await h.sent;
});
