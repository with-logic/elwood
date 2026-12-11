/** Replays raw input during a composer clear acknowledgment (PRD §5.3, C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

const idle = readNativeInputFrame(
  new URL("../fixtures/claude-2.1.310/named-empty-input.json", import.meta.url),
);

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

test.each([
  "before",
  "after",
] as const)("C-API-56 caller typing during clear acknowledgment holds the next message when Stop comes %s idle paint", async (timing) => {
  const { facade, cwd, helper } = createFacadeFixture("claude", {
    initialSize: { cols: idle.cols, rows: idle.rows },
  });
  const live = await facade.start();
  const pty = helper.ptys[0]!;
  const hooks = nativeHooks("claude", live, cwd, pty);
  const clear = "\u0015\u000b";
  const draft = "my draft";
  const initial = "\u001b[200~displaced\u001b[201~";
  const waiting = "\u001b[200~waiting\u001b[201~";
  try {
    await hooks.ready();
    pty.emitData(nativeFrameOutput(idle));
    await live.terminal.settled();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    pty.failOnWrite = "\r";
    const displaced = live.sendMessage("displaced").catch((error: unknown) => error);
    const held = live.sendMessage("waiting");
    void held.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(200);
    expect(pty.writes).toEqual([initial, clear]);

    await facade.sendKeys(draft);
    const rows = idle.text.split("\n");
    rows[idle.cursorY] = `❯ ${draft}`;
    pty.emitData(nativeFrameOutput({ ...idle, text: rows.join("\n"), cursorX: 2 + draft.length }));
    await vi.advanceTimersByTimeAsync(25);
    await live.terminal.settled();
    const displacedError = await displaced;
    expect(pty.writes).toEqual([initial, clear, draft]);
    expect(displacedError).toMatchObject({ code: "wait_timeout" });

    pty.failOnWrite = undefined;
    await vi.advanceTimersByTimeAsync(250);
    expect(pty.writes).toEqual([initial, clear, draft]);

    const paintIdle = async () => {
      pty.emitData(nativeFrameOutput(idle));
      await vi.advanceTimersByTimeAsync(200);
    };
    // A delayed clear can paint too early, and a hook can reopen logical readiness
    // before the caller's edit has left the composer. Neither alone can send.
    if (timing === "before") {
      await hooks.stop("previous-turn");
      expect(live.status).toBe("ready");
      await vi.advanceTimersByTimeAsync(200);
    } else {
      await paintIdle();
      expect(live.status).toBe("running");
    }
    expect(pty.writes).toEqual([initial, clear, draft]);
    if (timing === "before") await paintIdle();
    else {
      await hooks.stop("previous-turn");
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(live.status).toBe("running");
    expect(pty.writes).toEqual([initial, clear, draft, waiting, "\r"]);
    await held;
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});
