/** Codex 0.178.0 renders one space on blank draft rows (PRD §5.3, C-API-76). */
import { expect, test, vi } from "vitest";
import { composerClearKeys } from "../../src/core/input/constants.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";
import { composer, startWorkingSession } from "./working-composer-fixture.ts";

const initialSize = { cols: 80, rows: 20 };
const rule = "─".repeat(initialSize.cols);
const footer = "  GPT-6-Astra xhigh · /tmp/project";
const idle = "› Ask Codex to do anything";

function frame(rows: readonly string[], below = footer) {
  const last = rows.at(-1);
  if (last === undefined) throw new Error("A draft needs a cursor row.");
  return nativeFrameOutput({
    text: [rule, ...rows, rule, below].join("\n"),
    cursorY: rows.length,
    cursorX: rows[0] === idle ? 2 : Math.max(2, last.length),
    visible: true,
    title: "",
  });
}

async function stage(payload: string, method: "sendMessage" | "sendPrompt" = "sendMessage") {
  const h = await start({ initialSize });
  await h.draw(frame([idle]));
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
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.sent;

  // Submission releases the paste before Codex repaints. The same frame must now hold.
  const next = h.session.sendPrompt("next");
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(500);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.draw(frame([idle]));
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
    frame(shown.toSpliced(2, 0, " ")),
    frame(shown.with(5, "  What happened")),
    frame([...shown, " "]),
    frame(shown, "  Press Enter to confirm"),
  ]) {
    await h.draw(other);
    await vi.advanceTimersByTimeAsync(300);
    expect(h.writes()).toEqual([paste(quoted)]);
  }
  await h.draw(frame(shown));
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
  await h.draw(frame(rows.with(2, "  changed")));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(payload)]);
  await h.draw(frame(rows));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(payload), "\r"]);
  await h.sent;
});

test("C-API-76 a short row cannot explain an extra line break in a draft", async () => {
  const payload = "short word\n\nlast";
  const h = await stage(payload);
  await h.draw(frame(["› short", "  word", " ", "  last"]));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(payload)]);
  await h.draw(frame(["› short word", " ", "  last"]));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(payload), "\r"]);
  await h.sent;
});

test("C-API-31 recovery requires a new paint after Enter and keeps the original payload", async () => {
  const h = await stage(quoted);
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(1_300);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.sent;
  await h.draw(frame(shown.with(0, "› different")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(quoted), "\r", "\r"]);
});

test("C-API-56 a cancelled blank-line draft still permits its own clear keys", async () => {
  const h = await start({ initialSize });
  await h.draw(frame([idle]));
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const controller = new AbortController();
  const cancelled = expect(
    h.session.sendMessage(quoted, { signal: controller.signal }),
  ).rejects.toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "paste" },
  });
  await vi.advanceTimersByTimeAsync(1);
  await h.draw(frame(shown));
  controller.abort();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual([paste(quoted), composerClearKeys]);
  await h.draw(frame([idle]));
  await vi.advanceTimersByTimeAsync(100);
  await cancelled;
  const next = h.session.sendPrompt("next");
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(quoted), composerClearKeys, paste("next"), "\r"]);
  await next;
});

test("C-API-76 a token that fits on the preceding row cannot explain a wrap", async () => {
  const prefix = "x".repeat(76);
  const payload = `${prefix}zz\n\nlast`;
  const h = await stage(payload);
  await h.draw(frame([`› ${prefix}`, "  zz", " ", "  last"]));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(payload)]);
  await h.draw(frame([`› ${prefix}z`, "  z", " ", "  last"]));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(payload), "\r"]);
  await h.sent;
});

test("C-API-76 a blank row with CRLF and tabs preserves the pasted bytes", async () => {
  const payload = "a\tb\t\r\n\r\nlast";
  const h = await stage(payload);
  await h.draw(frame(["› a b", " ", "  last"]));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(payload), "\r"]);
  await h.sent;
});

test("C-API-76 a working draft with blank lines keeps the draft clearance deadline", async () => {
  const h = await startWorkingSession();
  await h.draw(composer());
  const first = h.session.sendGuidance(quoted);
  void first.catch(() => {});
  const second = h.session.sendGuidance("next", { inputTargetTimeout: "never" });
  const outcome = second.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(1);
  await h.draw(composer({ draft: quoted.replace(". \n", ".\n") }));
  await vi.advanceTimersByTimeAsync(250);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await first;
  vi.advanceTimersByTime(600_001);
  await vi.advanceTimersByTimeAsync(100);
  expect(h.warnings).toContainEqual(expect.objectContaining({ code: "composer_draft_pending" }));
  expect(await outcome).toMatchObject({ code: "wait_timeout", details: { dispatchStage: "none" } });
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
});

test("C-API-76 recovery cannot restart the next prompt's warning timer", async () => {
  const h = await stage(quoted);
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(300);
  await h.sent;
  const next = h.session.sendPrompt("next").catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(4_500);
  vi.advanceTimersByTime(115_501);
  expect(h.warnings).toContainEqual(
    expect.objectContaining({ code: "screen_unrecognized", check: "input_target" }),
  );
  vi.advanceTimersByTime(480_000);
  await vi.advanceTimersByTimeAsync(100);
  expect(await next).toMatchObject({ code: "wait_timeout" });
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
});
