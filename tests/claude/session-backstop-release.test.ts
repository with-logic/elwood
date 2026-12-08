/**
 * From the readiness backstop, a Claude session sends held input onto a screen Elwood does not
 * recognize, but never onto its first launch's terminal-setup offer or trust question, and only a
 * full backstop after a person's last key (PRD §5.3, §5.4, C-API-76).
 */
import { afterEach, expect, test, vi } from "vitest";
import { type ClaudeSessionApi, type ElwoodSessionStatus, startClaude } from "../../src/index.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: ClaudeSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

/** Claude's first-launch offer, where Enter edits the user's own terminal configuration. */
const terminalSetup =
  " Use Claude Code's terminal setup?\n\n ❯ 1. Yes, use recommended settings\n   2. No\n\n Esc to skip";
/** A screen a future Claude might draw, which no rule recognizes. */
const unknown = " Welcome to a Claude Elwood has never seen\n\n > ";

async function start() {
  installFakes();
  const session = await startClaude({ cwd: tempDir(), readinessBackstopMs: 15_000 });
  sessions.push(session);
  const statuses: ElwoodSessionStatus[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const paint = async (frame: string) => {
    ptys[0]!.emitData(`\u001b[2J\u001b[H${tty(frame)}`);
    const settled = session.terminal.settled();
    await vi.advanceTimersByTimeAsync(0);
    await settled;
  };
  return { session, statuses, paint, writes: () => ptys[0]!.writes };
}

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
  expect(writes()).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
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
  expect(writes()).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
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
  expect(writes()).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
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
  expect(writes()).toEqual(["\r", "\u001b[200~hello\u001b[201~", "\r"]);
});
