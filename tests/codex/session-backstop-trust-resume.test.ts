/**
 * A resumed Codex session whose trust prompt autotrust answered, with its composer repainted
 * without its input cursor and its configured composer evidence hidden by a test seam, holds
 * input until the backstop and not from it, as a fresh start does (PRD §5.3, §5.4, C-API-76,
 * C-TRUST-01).
 */
import { afterEach, expect, test, vi } from "vitest";
import { type CodexSessionApi, resumeCodex, startCodex } from "../../src/index.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { observeBackstopSession } from "../helpers/backstop-session.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { legacyTrustFor } from "./launch-trust-frames.ts";

const sessions: CodexSessionApi[] = [];
afterEach(async () => {
  resetRuntimeSeamsForTests();
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

/** The backstop the resumed session starts with. */
const backstopMs = 20_000;
const held = "held behind the resumed session's trust answer";
const paste = (text: string) => `\u001b[200~${text}\u001b[201~`;

/** A resumed session under autotrust on the fake PTY's second process, its clock faked. */
async function resumedUnderAutotrust() {
  installFakes();
  const cwd = tempDir();
  const original = await startCodex({ cwd });
  await ptys[0]!.dispatchHook(original.elwoodSessionId, {
    hook_event_name: "SessionStart",
    session_id: "codex-resume",
    cwd,
    source: "startup",
    model: "fixture",
  });
  await original.stop();
  setConfiguredComposerHiddenForTests(true);
  const session = await resumeCodex({
    cwd,
    elwoodSessionId: original.elwoodSessionId,
    autotrust: true,
    readinessBackstopMs: backstopMs,
  });
  sessions.push(session);
  return { cwd, session, ...(await observeBackstopSession(session, () => ptys[1]!)) };
}

test("C-API-76 C-TRUST-01 a resumed Codex session's answered trust prompt holds input past the backstop until a verified composer", async () => {
  const { cwd, session, paint, statuses, writes } = await resumedUnderAutotrust();
  const sent = session.sendMessage(held);
  sent.catch(() => {});
  await paint(tty(legacyTrustFor(cwd)));
  expect(writes()).toEqual(["1\r"]);
  // Codex's composer is back, but not its input cursor, so the answer is never verified.
  await paint(codexTty(codexComposer, false));
  await vi.advanceTimersByTimeAsync(backstopMs - 1_000);
  expect(writes()).toEqual(["1\r"]);
  expect(statuses).not.toContain("ready");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).toEqual(["1\r"]);
  setConfiguredComposerHiddenForTests(false);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual(["1\r", paste(held), "\r"]);
  expect(statuses).toContain("ready");
});
