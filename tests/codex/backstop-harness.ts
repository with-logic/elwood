/**
 * A fake-PTY Codex session for the readiness backstop's tests, with a 20-second backstop unless
 * a test sets one, and the screens they paint (PRD §5.3, §5.4, C-API-76, C-ATTN-11).
 */
import { afterEach, vi } from "vitest";
import { startCodex } from "../../src/codex/session/index.ts";
import type { CodexSessionApi, StartCodexOptions } from "../../src/index.ts";
import { observeBackstopSession } from "../helpers/backstop-session.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: CodexSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

/** Codex 0.164's boot composer: Codex's own startup screen, which a late trust gate can follow. */
export const boot = capturedFrame("codex-0.164.0/boot/boot-composer").trimEnd();
/** Codex 0.171.0's sign-in screen (on the startup denylist), and a long screen on no list. */
export { signIn, unmatchedSignIn } from "./sign-in-frames.ts";
/** Codex 0.164.0's Folder access prompt: a recognized dialog. */
export const folderAccess = capturedFrame("codex-0.164.0/trust/folder-access").trimEnd();
/** A screen a future Codex might draw, which no rule recognizes. */
export const unknown = "Welcome to a Codex Elwood has never seen\n\n› Ask anything";
export const paste = (text: string) => `\u001b[200~${text}\u001b[201~`;
/** The backstop these sessions start with. */
export const backstopMs = 20_000;

/**
 * Start a session in `cwd`, its launch folder. A workspace prompt that automation answers must
 * name it, or the repository root Codex trusts for it.
 */
export async function start(
  options: Partial<StartCodexOptions> = {},
  fakes: Parameters<typeof installFakes>[0] = {},
) {
  installFakes(fakes);
  const { cwd = tempDir() } = options;
  const session = await startCodex({ readinessBackstopMs: backstopMs, ...options, cwd });
  sessions.push(session);
  return { cwd, session, ...(await observeBackstopSession(session, () => ptys[0]!)) };
}
