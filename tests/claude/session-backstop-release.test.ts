/**
 * From the readiness backstop, a Claude session sends held input onto a screen Elwood does not
 * recognize, but never onto its first launch's terminal-setup offer or trust question, only a
 * full backstop after a person's last key, not past a listed screen that follows the release,
 * and not onto its banner drawn alone. A launch that never marks its handoff keeps the release
 * off, and Claude's verified composer still makes it ready (PRD §4.2, §5.3, §5.4, C-API-76,
 * C-PTY-10).
 */
import { expect, test, vi } from "vitest";
import { claudeComposer, claudeTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { loginMethod, paste, start, unknown } from "./backstop-harness.ts";

/** Claude's first-launch offer, where Enter edits the user's own terminal configuration. */
const terminalSetup =
  " Use Claude Code's terminal setup?\n\n ❯ 1. Yes, use recommended settings\n   2. No\n\n Esc to skip";

test("C-API-76 Claude sends held input at the backstop onto a screen it does not recognize", async () => {
  const { session, statuses, paint, writes } = await start();
  const sent = session.sendMessage("hello");
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(14_900);
  expect(statuses).toEqual(["blocked"]);
  expect(writes()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_100);
  await sent;
  expect(statuses).toEqual(["blocked", "ready", "running"]);
  expect(writes()).toEqual([paste("hello"), "\r"]);
});

test("C-API-76 Claude never sends onto its terminal-setup offer, and sends once it is gone", async () => {
  const { session, statuses, paint, writes } = await start();
  const sent = session.sendPrompt("hello");
  void sent.catch(() => {});
  await paint(terminalSetup);
  await vi.advanceTimersByTimeAsync(45_000);
  expect(statuses).toEqual(["blocked"]);
  expect(writes()).toEqual([]);
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(statuses).toEqual(["blocked", "ready", "running"]);
  expect(writes()).toEqual([paste("hello"), "\r"]);
});

test("C-API-76 Claude never sends onto a trust question it cannot parse", async () => {
  const { session, statuses, paint, writes } = await start();
  const sent = session.sendMessage("hello");
  await paint(" This folder is new to Claude\n\n   [ No, exit ]   [ Yes, I trust this folder ]");
  await vi.advanceTimersByTimeAsync(45_000);
  expect(statuses).toEqual(["blocked"]);
  expect(writes()).toEqual([]);
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("hello"), "\r"]);
});

test("C-API-76 a person answering the text-style picker re-arms the release a backstop later", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("hello");
  await paint(capturedFrame("claude-2.1.332/startup/theme-picker").trimEnd());
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes()).toEqual([]);
  await session.sendKeys("\r");
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(14_900);
  expect(writes()).toEqual(["\r"]);
  await vi.advanceTimersByTimeAsync(1_100);
  await sent;
  expect(writes()).toEqual(["\r", paste("hello"), "\r"]);
});

test("C-API-76 a listed screen after the release blocks Claude's pending Enter until it clears", async () => {
  const { session, paint, reports, writes } = await start();
  const sent = session.sendMessage("hello");
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(writes()).toEqual([paste("hello")]);
  const atRelease = reports().length;
  // The paste took the release, and Claude's login method choice replaced the screen before its Enter.
  await paint(loginMethod);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.status).toBe("blocked");
  expect(reports().slice(atRelease)).toEqual(["attention claude-unrecognized-startup"]);
  expect(writes()).toEqual([paste("hello")]);
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(session.status).not.toBe("blocked");
  expect(reports().slice(atRelease)).toEqual(["attention claude-unrecognized-startup"]);
  expect(writes()).toEqual([paste("hello"), "\r"]);
});

test("C-API-76 a host's answerDialog call re-arms Claude's release a full backstop after it", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("after the host's answer");
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(10_000);
  void session.answerDialog("unlisted", "unknown").catch(() => {});
  await vi.advanceTimersByTimeAsync(14_000);
  expect(writes()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(writes()).toEqual([paste("after the host's answer"), "\r"]);
  await sent;
});

test("C-API-76 Claude's banner drawn alone holds input past the backstop", async () => {
  const { session, statuses, paint, writes } = await start();
  const sent = session.sendMessage("hello");
  await paint(capturedFrame("claude-2.1.310/trust-slow-boot/banner-only").trimEnd());
  await vi.advanceTimersByTimeAsync(20_000);
  expect(statuses).not.toContain("ready");
  expect(writes()).toEqual([]);
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("hello"), "\r"]);
});

test("C-PTY-10 C-API-76 a Claude launch that never marks its handoff keeps the release off, and its composer still readies it", async () => {
  const { session, statuses, paintStartupFile, writes } = await start();
  const sent = session.sendMessage("hello");
  // The launch shell had no terminal to write its marker on, so none of its output is marked.
  await paintStartupFile(`\u001b[2J\u001b[H${tty(unknown)}`);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(statuses).toEqual(["blocked"]);
  expect(writes()).toEqual([]);
  await paintStartupFile(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(statuses).toContain("ready");
  expect(writes()).toEqual([paste("hello"), "\r"]);
});
