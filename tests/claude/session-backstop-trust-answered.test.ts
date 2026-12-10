/**
 * With autotrust answering Claude's trust question and its composer hidden from trust clearance
 * and from configured-composer recognition, so the answer is never verified, the answered
 * question holds input until the backstop and not from it, where its screen is reported; a
 * prompt sent meanwhile waits for that release; a recognized dialog in its place still holds,
 * and is no unrecognized screen (PRD §5.3, §5.4, C-API-76, C-TRUST-01).
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The tests share their launch and answer steps, which assert as they go.
import { afterEach, expect, test, vi } from "vitest";
import { setTrustClearanceHiddenForTests } from "../../src/core/trust/clearance-seam.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { claudeLoginSuccess } from "../fixtures/claude-login.ts";
import { claudeComposer, claudeTrust, claudeTty } from "../fixtures/trust-composer.ts";
import { startupScreenReports } from "../helpers/backstop-session.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

afterEach(resetRuntimeSeamsForTests);

const held = "held behind Claude's trust answer";
const second = "sent while the answer holds";
const trustQuestion = `${claudeTrust}\n❯ 1. Yes, I trust this folder\n  2. No, exit`;

/** A session whose trust question autotrust answered, with its composer hidden and a message queued. */
async function answered() {
  setConfiguredComposerHiddenForTests(true);
  setTrustClearanceHiddenForTests(true);
  const launched = await start({ autotrust: true });
  const sent = launched.session.sendMessage(held);
  // A test that leaves the prompt up tears the session down with this send still queued.
  sent.catch(() => {});
  await launched.paint(trustQuestion);
  // Autotrust answers this numbered question with Yes's number.
  expect(launched.writes()).toEqual(["1\r"]);
  return { ...launched, sent, trustAnswerWriteCount: launched.writes().length };
}

test("C-API-76 C-TRUST-01 Claude's answered trust question holds input until the backstop, and not from it", async () => {
  const { draw, sent, statuses, writes, activities, trustAnswerWriteCount } = await answered();
  await draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(backstopMs - 1_000);
  expect(writes().slice(trustAnswerWriteCount)).toEqual([]);
  expect(statuses).not.toContain("ready");
  await vi.advanceTimersByTimeAsync(5_000);
  await sent;
  expect(writes().slice(trustAnswerWriteCount)).toEqual([paste(held), "\r"]);
  expect(statuses).toContain("ready");
  // The answered question is no recognized hold from the backstop, so its screen is reported.
  expect(startupScreenReports(activities)).toEqual(["initial_ready_backstop"]);
});

test("C-API-76 a prompt sent while Claude's answered trust question holds input waits for the release", async () => {
  const { draw, session, writes, trustAnswerWriteCount } = await answered();
  await draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  session.sendPrompt(second).catch(() => {});
  await vi.advanceTimersByTimeAsync(backstopMs - 1_000);
  expect(writes().slice(trustAnswerWriteCount)).toEqual([]);
  await vi.advanceTimersByTimeAsync(5_000);
  // The prompt bypasses the readiness queue and starts a turn (§5.3). The message
  // queued earlier goes out on that turn's Stop, which this fake never sends.
  expect(writes().slice(trustAnswerWriteCount)).toEqual([paste(second), "\r"]);
});

test("C-API-76 C-TRUST-01 a recognized dialog in place of Claude's answered trust question holds input, and is no unrecognized screen", async () => {
  const { paint, statuses, writes, activities, trustAnswerWriteCount } = await answered();
  await paint(claudeLoginSuccess);
  await vi.advanceTimersByTimeAsync(3 * backstopMs);
  expect(writes().slice(trustAnswerWriteCount)).toEqual([]);
  expect(statuses).not.toContain("ready");
  expect(startupScreenReports(activities)).toEqual([]);
});
