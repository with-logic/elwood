/**
 * A resumed Claude session whose trust question autotrust answered, with its composer hidden
 * from trust clearance and configured-composer recognition by test seams, holds input until
 * the backstop and not from it, as a fresh start does (PRD §5.3, §5.4, C-API-76, C-TRUST-01).
 */
import { afterEach, expect, test, vi } from "vitest";
import { setTrustClearanceHiddenForTests } from "../../src/core/trust/clearance-seam.ts";
import { type ClaudeSessionApi, resumeClaude, startClaude } from "../../src/index.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { claudeComposer, claudeTrust, claudeTty, tty } from "../fixtures/trust-composer.ts";
import { observeBackstopSession } from "../helpers/backstop-session.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: ClaudeSessionApi[] = [];
afterEach(async () => {
  resetRuntimeSeamsForTests();
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

/** The backstop the resumed session starts with. */
const backstopMs = 15_000;
const held = "held behind the resumed session's trust answer";
const paste = (text: string) => `\u001b[200~${text}\u001b[201~`;

/** A resumed session under autotrust on the fake PTY's second process, its clock faked. */
async function resumedUnderAutotrust() {
  installFakes();
  const cwd = tempDir();
  const original = await startClaude({ cwd });
  await ptys[0]!.dispatchHook(original.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "claude-resume",
    cwd,
    prompt: "existing conversation",
    model: "fixture",
  });
  await original.stop();
  setConfiguredComposerHiddenForTests(true);
  setTrustClearanceHiddenForTests(true);
  const session = await resumeClaude({
    cwd,
    elwoodSessionId: original.elwoodSessionId,
    autotrust: true,
    readinessBackstopMs: backstopMs,
  });
  sessions.push(session);
  return { session, ...(await observeBackstopSession(session, () => ptys[1]!)) };
}

test("C-API-76 C-TRUST-01 a resumed Claude session's answered trust question holds input past the backstop until a verified composer", async () => {
  const { session, paint, draw, statuses, writes } = await resumedUnderAutotrust();
  const sent = session.sendMessage(held);
  sent.catch(() => {});
  await paint(tty(`${claudeTrust}\n❯ 1. Yes, I trust this folder\n  2. No, exit`));
  // Autotrust answers this numbered question with Yes's number.
  expect(writes()).toEqual(["1\r"]);
  await draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(backstopMs - 1_000);
  expect(writes()).toEqual(["1\r"]);
  expect(statuses).not.toContain("ready");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).toEqual(["1\r"]);
  setTrustClearanceHiddenForTests(false);
  setConfiguredComposerHiddenForTests(false);
  await draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual(["1\r", paste(held), "\r"]);
  expect(statuses).toContain("ready");
});
