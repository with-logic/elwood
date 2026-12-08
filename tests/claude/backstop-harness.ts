/**
 * A fake-PTY Claude session for the readiness backstop's release tests, with a 15-second
 * backstop, and the screens they paint (PRD §5.3, §5.4, C-API-76).
 */
import { afterEach, vi } from "vitest";
import {
  type ClaudeSessionApi,
  type ElwoodSessionStatus,
  type StartClaudeOptions,
  startClaude,
} from "../../src/index.ts";
import { tty } from "../fixtures/trust-composer.ts";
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
/** Claude 2.1.339's login method choice: held only by the startup refusal list. */
export const loginMethod = capturedFrame("claude-2.1.339/startup/login-method-100").trimEnd();
export const paste = (text: string) => `\u001b[200~${text}\u001b[201~`;

export async function start(options: Partial<StartClaudeOptions> = {}) {
  installFakes();
  const session = await startClaude({ cwd: tempDir(), readinessBackstopMs: 15_000, ...options });
  sessions.push(session);
  const statuses: ElwoodSessionStatus[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  // The startup warning gate opens on a real timer before this test takes over the clock.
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
