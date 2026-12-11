/** Low-level delivery and ergonomic turns share a composer with distinct readiness rules. */
import { afterEach, expect, test, vi } from "vitest";
import { emptyComposer, workingComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(resetAdapters);

const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

test.each([
  "claude",
  "codex",
] as const)("C-API-19 %s facade send waits for readiness after a raw message", async (agent) => {
  const { facade, helper, cwd } = createFacadeFixture(agent);
  const session = await facade.start();
  const pty = helper.ptys[0]!;
  const native = nativeHooks(agent, session, cwd, pty);
  let second: Promise<string> | undefined;
  try {
    pty.emitData(emptyComposer(agent));
    await session.terminal.settled();
    await native.ready();
    await expect.poll(() => session.status).toBe("ready");
    vi.useFakeTimers();
    const first = session.sendMessage("raw message");
    await vi.advanceTimersByTimeAsync(250);
    expect(pty.writes).toEqual([paste("raw message"), "\r"]);
    await first;
    await native.submit("raw-turn", "raw message");
    pty.emitData(workingComposer(agent));
    await vi.advanceTimersByTimeAsync(100);
    expect(session.status).toBe("running");

    second = facade.send("ergonomic message");
    void second.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([paste("raw message"), "\r"]);

    await native.stop("raw-turn", "first reply");
    pty.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([paste("raw message"), "\r", paste("ergonomic message"), "\r"]);

    pty.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pty.writes.filter((value) => value === paste("ergonomic message"))).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    await facade.teardown();
    await second?.catch(() => undefined);
  }
});
