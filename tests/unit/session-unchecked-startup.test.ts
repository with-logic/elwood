/** The raw session keeps the usual startup write gate for calls using unchecked (C-API-80). */
import { afterEach, expect, test, vi } from "vitest";
import { startClaude } from "../../src/index.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { nativeHooks, prepareAdapter, resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(resetAdapters);

test("C-API-80 raw Claude holds an unchecked prompt made before the first ready transition", async () => {
  const { helper, cwd } = prepareAdapter("claude");
  const session = await startClaude({ cwd, initialSize: { cols: 200, rows: 35 } });
  const pty = helper.ptys[0]!;
  try {
    vi.useFakeTimers();
    pty.emitData("\x1b[2J\x1b[H\x1b[?25h\x1b[?2004hAn unfamiliar startup screen");
    await vi.advanceTimersByTimeAsync(500);
    const sent = session.sendPrompt("wait for first readiness", { inputTarget: "unchecked" });
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);

    pty.emitData(emptyComposer("claude"));
    await nativeHooks("claude", session, cwd, pty).ready();
    await vi.advanceTimersByTimeAsync(500);
    await sent;
    expect(pty.writes).toEqual(["\x1b[200~wait for first readiness\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
