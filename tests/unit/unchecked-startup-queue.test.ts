/** A prompt's startup budget elapses while another physical transaction owns the queue. */
import { afterEach, expect, test, vi } from "vitest";
import { pasteSettleDelayMs } from "../../src/core/input/index.ts";
import { createFacadeFixture, resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

test("C-API-80 a startup deadline elapsed in the queue permits immediate dispatch after the prior Enter", async () => {
  const { facade, helper } = createFacadeFixture("claude");
  const session = await facade.start();
  const pty = helper.ptys[0]!;
  try {
    vi.useFakeTimers();
    pty.emitData("Unknown native viewport");
    const first = session.sendPrompt("first", { inputTarget: "unchecked", startupWaitMs: 0 });
    void first.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1);
    const firstPaste = "\x1b[200~first\x1b[201~";
    expect(pty.writes).toEqual([firstPaste]);
    const second = session.sendPrompt("second", { inputTarget: "unchecked", startupWaitMs: 60 });
    void second.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(60);
    expect(pty.writes).toEqual([firstPaste]);
    const secondPaste = "\x1b[200~second\x1b[201~";
    // Observe the writes at release, before a fresh 60 ms budget could expire.
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs - 60);
    expect(pty.writes).toEqual([firstPaste, "\r", secondPaste]);
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([first, second]);
    expect(pty.writes).toEqual([firstPaste, "\r", secondPaste, "\r"]);
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});
