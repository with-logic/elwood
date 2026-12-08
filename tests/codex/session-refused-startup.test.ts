/**
 * A readiness hook that fires while a screen on Codex's startup refusal list is up marks nothing
 * and writes nothing, before the readiness deadline too; Codex's configured composer after it
 * releases the queued input once (PRD §5.3, §5.4, C-ATTN-14). Codex fires `SessionStart` only
 * with the first prompt, so the hook here stands for a version that would fire it earlier.
 */
import { afterEach, expect, test, vi } from "vitest";
import type { CodexSessionApi } from "../../src/index.ts";
import { startCodex } from "../../src/index.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: CodexSessionApi[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

async function paint(session: CodexSessionApi, bytes: string): Promise<void> {
  ptys[0]!.emitData(`\u001b[2J\u001b[H${bytes}`);
  const settled = session.terminal.settled();
  await vi.advanceTimersByTimeAsync(0);
  await settled;
}

test.each([
  ["sign-in screen", "codex-0.171.0/startup/sign-in"],
  ["sign-in submenu at 40 columns", "codex-0.174.0/startup/sign-in-other-40"],
  ["API key page", "codex-0.174.0/startup/api-key-page-100"],
])("C-ATTN-14 SessionStart under Codex's %s writes nothing until its composer", async (_, capture) => {
  installFakes();
  const session = await startCodex({ cwd: tempDir() });
  sessions.push(session);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const sent = session.sendMessage("hello");
  await paint(session, tty(capturedFrame(capture).trimEnd()));
  await becomeReady(session.elwoodSessionId, session.cwd);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(ptys[0]!.writes).toEqual([]);
  expect(session.status).not.toBe("ready");
  await paint(session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[0]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});
