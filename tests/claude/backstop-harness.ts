/**
 * A fake-PTY Claude session for the readiness backstop's release tests, with a 15-second
 * backstop, and the screens they paint (PRD §5.3, §5.4, C-API-76).
 */
import { afterEach, vi } from "vitest";
import { type ClaudeSessionApi, type StartClaudeOptions, startClaude } from "../../src/index.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { observeBackstopSession } from "../helpers/backstop-session.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: ClaudeSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

/** A screen a future Claude might draw, which no rule recognizes. */
export const unknown = " Welcome to a Claude Elwood has never seen\n\n > ";
/** Claude 2.1.339's login method choice: held only by the startup denylist. */
export const loginMethod = capturedFrame("claude-2.1.339/startup/login-method-100").trimEnd();
export const paste = (text: string) => `\u001b[200~${text}\u001b[201~`;
/** The backstop these sessions start with. */
export const backstopMs = 15_000;

export async function start(
  options: Partial<StartClaudeOptions> = {},
  fakes: Parameters<typeof installFakes>[0] = {},
) {
  installFakes(fakes);
  const session = await startClaude({
    cwd: tempDir(),
    readinessBackstopMs: backstopMs,
    ...options,
  });
  sessions.push(session);
  const observed = await observeBackstopSession(session, () => ptys[0]!);
  // Claude's screens are painted as on a TTY.
  return { session, ...observed, paint: (frame: string) => observed.paint(tty(frame)) };
}
