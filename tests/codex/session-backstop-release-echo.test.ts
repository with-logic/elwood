/** Codex checks native composer geometry for its staged Enter (C-API-76). */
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
const echoing = (draft: string) =>
  codexTty(codexComposer.replace("Ask Codex to do anything", draft));

test("C-API-76 Codex's echo of a held message quoting a listed phrase does not hold its Enter", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage(message);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(writes()).toEqual([paste(message)]);
  await paint(echoing(message));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste(message), "\r"]);
  await sent;
  expect(session.status).not.toBe("blocked");
});

test("C-API-76 a listed screen above Codex's echo of the held message still holds its Enter", async () => {
  const { session, paint, writes } = await start();
  void session.sendMessage(message).catch(() => {});
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(10_000);
  await paint(tty(`Codex 9.0 is here\n\n  [ Update now ]    [ Later ]\n\n› ${message}`));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(writes()).toEqual([paste(message)]);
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
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(writes()).toEqual([paste(text)]);
  // The screen replaces the composer: no echo of the message ends right before the cursor.
  await paint(draw(screen));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(writes()).not.toContain("\r");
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
