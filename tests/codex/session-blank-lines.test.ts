/** Codex 0.175 and 0.178 draw each blank draft line as one space (PRD §5.3, C-API-76). */
import { expect, test, vi } from "vitest";
import { paste } from "./backstop-harness.ts";
import {
  acceptPrompt,
  frame,
  idle,
  quoted,
  resumeIdle,
  shown,
  stage,
} from "./blank-lines-fixture.ts";

test("C-API-76 a trailing space before blank lines does not hold Enter", async () => {
  const h = await stage(quoted, "sendPrompt");
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.sent;
  await acceptPrompt(h, quoted);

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

test("C-API-73 a freshly repainted multiline draft still holds an unchecked successor", async () => {
  const h = await stage(quoted, "sendPrompt");
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(300);
  await h.sent;
  const next = h.session.sendPrompt("next", { inputTarget: "unchecked" });
  void next.catch(() => undefined);
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(5_200);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.draw(frame([idle]));
  await vi.advanceTimersByTimeAsync(300);
  await next;
  expect(h.writes()).toEqual([paste(quoted), "\r", paste("next"), "\r"]);
});

test.each([
  ["a different first line", frame(shown.with(0, "› different"))],
  ["an option row for a blank line", frame(shown.with(2, " 1. Yes"))],
  ["an unpainted blank row", frame(shown.with(2, ""))],
  ["an extra blank row", frame(shown.toSpliced(2, 0, " "))],
  ["an incomplete last line", frame(shown.with(5, "  What happened"))],
  ["a trailing blank row", frame([...shown, " "])],
  ["a non-native footer", frame(shown, "  Press Enter to confirm")],
])("C-API-76 blank rows hold Enter on %s", async (_, other) => {
  const h = await stage(quoted);
  await h.draw(other);
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(quoted)]);
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.sent;
});

test("C-API-76 an Ultra draft with blank lines submits once", async () => {
  const h = await stage(quoted, "sendMessage", "»");
  await h.draw(frame(shown.with(0, "» question")));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.sent;
});

test("C-API-76 a resumed session submits a draft with blank lines once", async () => {
  const h = await resumeIdle();
  const sent = h.session.sendMessage(quoted);
  await vi.advanceTimersByTimeAsync(1);
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await sent;
});

test("C-API-76 Codex can wrap at a word or split a token beside a blank line", async () => {
  const first = "x".repeat(76);
  const second = "y".repeat(76);
  const payload = `start\n${first} wrapped \n\n${second}界\nlast`;
  const h = await stage(payload);
  const rows = ["› start", `  ${first}`, "  wrapped", " ", `  ${second}`, "  界", "  last"];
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
