/** A quoted startup label supplies no composer evidence (C-API-76). */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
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

test("C-API-76 a listed screen above an apparent input echo keeps startup input held", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage(message);
  await paint(tty(`Codex 9.0 is here\n\n  [ Update now ]    [ Later ]\n\n› ${message}`));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(writes()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste(message), "\r"]);
});

test.each([
  [
    "update offer, its cursor hidden",
    "Update now",
    (frame: string) => codexTty(frame, false),
    offer,
    ["2"],
  ],
  [
    "sign-in options, a visible cursor before the phrase",
    "Sign in with ChatGPT",
    cursorOnPhrase,
    signInOptions,
    [],
  ],
] as const)("C-API-76 Codex's %s still holds the queued write when the held message is its only listed phrase", async (_, text, draw, screen, automationKeys) => {
  const { session, paint, writes } = await start();
  void session.sendMessage(text).catch(() => {});
  await paint(draw(screen));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(writes()).toEqual(automationKeys);
});

test("C-API-76 an answerDialog call gives no write authority on an unfamiliar screen", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("after the host's answer");
  void sent.catch(() => {});
  await paint(tty("A screen Elwood does not know"));
  await vi.advanceTimersByTimeAsync(15_000);
  void session.answerDialog("unlisted", "unknown").catch(() => {});
  await vi.advanceTimersByTimeAsync(25_000);
  expect(writes()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("after the host's answer"), "\r"]);
});
