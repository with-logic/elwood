/** A startup persona owns the first physical submission across ready-listener reentry (C-API-21/80). */
import { afterEach, expect, test, vi } from "vitest";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});
test.each([
  "submitted",
  "write failed",
] as const)("C-API-21 first-ready observer waits for persona result: %s", async (result) => {
  const { facade, helper, cwd } = createFacadeFixture("claude", { persona: "first" });
  const session = await facade.start();
  const pty = helper.ptys[0]!;
  const persona = "\x1b[200~first\x1b[201~";
  try {
    vi.useFakeTimers();
    if (result === "write failed") pty.failOnWrite = persona;
    let sent: Promise<void> | undefined;
    session.on("status", ({ status }) => {
      if (status === "ready" && !sent) {
        sent = session.sendPrompt("second", { inputTarget: "unchecked", startupWaitMs: 0 });
        void sent.catch(() => undefined);
      }
    });
    pty.emitData(emptyComposer("claude"));
    await nativeHooks("claude", session, cwd, pty).ready();
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toBeDefined();
    if (result === "write failed") {
      expect(pty.writes).toEqual(["\x15\x0b"]); // Only failed-draft cleanup reached the PTY.
      pty.emitData(emptyComposer("claude"));
      await vi.advanceTimersByTimeAsync(500);
      await expect(sent).rejects.toThrow("terminal disposed");
    } else {
      expect(pty.writes).toEqual([persona, "\r", "\x1b[200~second\x1b[201~", "\r"]);
      await sent;
    }
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});
