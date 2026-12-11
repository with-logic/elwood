/** A changed Claude login acknowledgement stays outside Elwood's write authority (§5.3, C-API-43). */
import { afterEach, expect, test, vi } from "vitest";
import { startClaude } from "../../src/index.ts";
import { claudeLoginSuccess } from "../fixtures/claude-login.ts";
import { claudeComposer, claudeTty, tty } from "../fixtures/trust-composer.ts";
import { advanceUntil } from "../helpers/advance-until.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { ready } from "./login-helpers.ts";

// Keep node:timers/promises delays on the test clock while preserving deadline cancellation.
vi.mock(import("../../src/claude/login/abort.ts"), async (original) => {
  const real = await original();
  const delay = (ms: number, signal: AbortSignal) =>
    real.raceSettle(new Promise<void>((resolve) => setTimeout(resolve, ms)), signal);
  return { ...real, abortableDelay: delay, pollDelay: (signal: AbortSignal) => delay(100, signal) };
});

afterEach(resetFakes);

test("C-API-43 a queued caller cannot submit into the reworded login acknowledgement after the login times out", async () => {
  installFakes();
  const cwd = tempDir();
  const session = await startClaude({ cwd });
  try {
    const pty = ptys[0]!;
    pty.emitData(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
    await session.terminal.settled();
    await ready(cwd, session);
    vi.useFakeTimers();
    const login = session.login({ provideCode: () => "unused", timeoutMs: 2_000 });
    void login.catch(() => undefined);
    await advanceUntil(() => pty.writes.includes("\r"));
    expect(pty.writes).toEqual(["/login", "\r"]);

    const changed = claudeLoginSuccess.replace("Press Enter to continue", "Press Enter to proceed");
    await paintSettled(pty, session, tty(changed));
    const queued = session.sendMessage("after login");
    void queued.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual(["/login", "\r"]);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(login).rejects.toMatchObject({ code: "login_timeout" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pty.writes).toEqual(["/login", "\r", "\u001b"]);
    await paintSettled(pty, session, claudeTty(claudeComposer));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pty.writes).toEqual([
      "/login",
      "\r",
      "\u001b",
      "\u001b[200~after login\u001b[201~",
      "\r",
    ]);
    await queued;
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
