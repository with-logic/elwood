/**
 * After the backstop's release, the CLI echoes Elwood's own staged paste in its composer. A
 * message that quotes a startup-denylist phrase is no listed screen, so its Enter still goes;
 * a listed screen drawn above the echo, or one whose only listed phrase is the message without
 * its echo right before a visible cursor, still holds it. A host's `answerDialog` call before
 * the release re-arms it, as raw caller input does (PRD §5.3, §5.4, C-API-76).
 */
import { expect, test, vi } from "vitest";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, signIn, start } from "./backstop-harness.ts";

const message = "Update now the README, please";
/** Codex 0.174.0's update offer, whose only listed phrase is `Update now`. */
const offer = capturedFrame("codex-0.174.0/update/offer-100x30").trimEnd();
/** `frame` with a visible cursor at column 3 of the row that holds `Sign in with ChatGPT`. */
const cursorOnPhrase = (frame: string) => {
  const row = frame.split("\n").findIndex((line) => line.includes("Sign in with ChatGPT"));
  return `${tty(frame)}\u001b[${row + 1};3H\u001b[?25h`;
};
/** Codex 0.171.0's sign-in options without the welcome header: one listed phrase. */
const signInOptions = signIn
  .split("\n")
  .filter((row) => !row.includes("Welcome to Codex"))
  .join("\n");
/** A screen no rule recognizes, its composer echoing `draft`. */
const echoing = (draft: string) => `Welcome to a Codex Elwood has never seen\n\n› ${draft}`;

test("C-API-76 Codex's echo of a held message quoting a listed phrase does not hold its Enter", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage(message);
  await paint(tty(echoing("Ask anything")));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes()).toEqual([paste(message)]);
  await paint(tty(echoing(message)));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste(message), "\r"]);
  await sent;
  expect(session.status).not.toBe("blocked");
});

test("C-API-76 a listed screen above Codex's echo of the held message still holds its Enter", async () => {
  const { session, paint, writes } = await start();
  void session.sendMessage(message).catch(() => {});
  await paint(tty(echoing("Ask anything")));
  await vi.advanceTimersByTimeAsync(20_000);
  await paint(tty(`Codex 9.0 is here\n\n  [ Update now ]    [ Later ]\n\n› ${message}`));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(writes()).toEqual([paste(message)]);
  expect(session.status).toBe("blocked");
});

test.each([
  [
    "update offer, its cursor hidden",
    "Update now",
    (frame: string) => codexTty(frame, false),
    offer,
  ],
  [
    "sign-in options, a visible cursor before the phrase",
    "Sign in with ChatGPT",
    cursorOnPhrase,
    signInOptions,
  ],
] as const)("C-API-76 Codex's %s still holds the Enter when the held message is its only listed phrase", async (_, text, draw, screen) => {
  const { session, paint, writes } = await start();
  void session.sendMessage(text).catch(() => {});
  await paint(tty(echoing("Ask anything")));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes()).toEqual([paste(text)]);
  // The screen replaces the composer: no echo of the message ends right before the cursor.
  await paint(draw(screen));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(writes()).not.toContain("\r");
  expect(session.status).toBe("blocked");
});

test("C-API-76 a host's answerDialog call re-arms Codex's release a full backstop after it", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("after the host's answer");
  await paint(tty(echoing("Ask anything")));
  await vi.advanceTimersByTimeAsync(15_000);
  void session.answerDialog("unlisted", "unknown").catch(() => {});
  await vi.advanceTimersByTimeAsync(19_000);
  expect(writes()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(writes()).toEqual([paste("after the host's answer"), "\r"]);
  await sent;
});
