/** Time spent waiting for Elwood's own resize is excluded from a render observation (C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import { writeUnsafe } from "../../src/core/input/abort.ts";
import { setupTerminalPty } from "../helpers/terminal-pty.ts";

afterEach(() => vi.useRealTimers());

test("C-API-56 an undrawn PTY spends the remaining one-second budget after a long resize", async () => {
  const { terminal, emit } = setupTerminalPty();
  try {
    emit("initial output");
    await terminal.settled();
    vi.useFakeTimers();
    vi.spyOn(terminal.xterm, "write").mockImplementationOnce(() => {});
    emit("output waiting in the renderer");
    const finished = vi.fn();
    const unsafe = writeUnsafe(terminal).then(finished);
    await vi.advanceTimersByTimeAsync(900);
    for (let rows = 8; rows < 16; rows++) {
      terminal.resize({ cols: 48, rows });
      await vi.advanceTimersByTimeAsync(200);
    }
    await vi.advanceTimersByTimeAsync(199); // 399 ms since resize, 99 ms into the remaining budget
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(finished).toHaveBeenCalledExactlyOnceWith(true);
    await unsafe;
  } finally {
    terminal.dispose();
  }
});
