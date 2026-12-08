/**
 * A readiness hook that fires while a screen on Codex's startup denylist is up marks nothing and
 * writes nothing, and only Codex's configured composer after it releases the queued input, once;
 * a resumed transcript or footer title that quotes an entry above that composer holds nothing
 * (PRD §5.3, §5.4, C-ATTN-14). Codex fires `SessionStart` only with the first prompt, so the
 * hook here stands for a version that would fire it earlier.
 */
import { afterEach, expect, test, vi } from "vitest";
import type { CodexSessionApi, ElwoodWarningEvent } from "../../src/index.ts";
import { resumeCodex, startCodex } from "../../src/index.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: CodexSessionApi[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

async function paint(session: CodexSessionApi, bytes: string, pty = 0): Promise<void> {
  ptys[pty]!.emitData(`\u001b[2J\u001b[H${bytes}`);
  const settled = session.terminal.settled();
  await vi.advanceTimersByTimeAsync(0);
  await settled;
}

async function startHeld(capture: string) {
  installFakes();
  const session = await startCodex({ cwd: tempDir() });
  sessions.push(session);
  const warnings: ElwoodWarningEvent[] = [];
  session.on("warning", (event) => warnings.push(event));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const sent = session.sendMessage("hello");
  await paint(session, tty(capturedFrame(capture).trimEnd()));
  await becomeReady(session.elwoodSessionId, session.cwd);
  return { session, sent, warnings };
}

test.each([
  ["sign-in screen", "codex-0.171.0/startup/sign-in"],
  ["sign-in submenu at 40 columns", "codex-0.174.0/startup/sign-in-other-40"],
  ["API key page", "codex-0.174.0/startup/api-key-page-100"],
])("C-ATTN-14 SessionStart under Codex's %s writes nothing until its composer", async (_, capture) => {
  const { session, sent } = await startHeld(capture);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(ptys[0]!.writes).toEqual([]);
  expect(session.status).not.toBe("ready");
  await paint(session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[0]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});

test("C-ATTN-14 Codex's boot composer after a denylisted screen releases nothing; the backstop warns", async () => {
  const { session, sent, warnings } = await startHeld("codex-0.174.0/startup/sign-in-other-100");
  await paint(session, codexTty(capturedFrame("codex-0.174.0/update/start-boot-composer")));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ptys[0]!.writes).toEqual([]);
  expect(warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  await paint(session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[0]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});

/** Real Codex 0.174.0 after a turn, at 70 columns, its prompt, reply and title quoting entries. */
const quotingTurn = capturedFrame("codex-0.174.0/composer/after-turn-70")
  .trimEnd()
  .replace("› Reply with just: ok", "› Should I pick Trust and continue?")
  .replace("• ok", "• Done.\n\n  The banner now reads Update now.")
  .replace("project · Reply\n  with ok", "project · Add\n  Update now");

test("C-ATTN-14 a resumed Codex transcript quoting denylist entries above its composer holds nothing", async () => {
  installFakes();
  const cwd = tempDir();
  const original = await startCodex({ cwd });
  await becomeReady(original.elwoodSessionId, cwd);
  await original.stop();
  const initialSize = { cols: 70, rows: 30 };
  const session = await resumeCodex({
    cwd,
    elwoodSessionId: original.elwoodSessionId,
    initialSize,
  });
  sessions.push(session);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const sent = session.sendMessage("hello");
  await paint(session, codexTty(quotingTurn), 1);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[1]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});
