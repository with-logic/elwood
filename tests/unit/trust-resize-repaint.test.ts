/** Trust keys already sent need a native redraw after a resize reread (C-PTY-09). */
import { afterEach, expect, test, vi } from "vitest";
import { codexNumberedRetry } from "../../src/codex/trust-retry.ts";
import { TrustPromptResponder } from "../../src/core/trust/responder.ts";
import { cachedLiveSnapshot, settledLiveSnapshot } from "../../src/terminal/cursor.ts";
import { claudeTrust, clearanceFor, codexTrust, tty } from "../fixtures/trust-composer.ts";
import { setupTerminalPty } from "../helpers/terminal-pty.ts";

afterEach(() => vi.useRealTimers());

test.each([
  {
    agent: "claude",
    frame: `${claudeTrust}\n❯ Yes, I trust this folder\n  No, exit`,
    repeats: "\u001b[H\r",
    before: ["\u001b[H\r"],
  },
  {
    agent: "codex",
    frame: `${codexTrust}\n› 1. Yes, continue\n  2. No, quit\nPress enter to continue`,
    repeats: "\r",
    before: ["1\r"],
  },
] as const)("C-PTY-09 $agent does not repeat a trust key on a resize reread alone", async ({
  agent,
  frame,
  before,
  repeats,
}) => {
  const write = vi.fn<(input: string) => void>();
  const hooks = agent === "codex" ? { numberedRetry: codexNumberedRetry } : {};
  const responder = new TrustPromptResponder(agent, clearanceFor(agent), true, hooks);
  const { terminal, emit } = setupTerminalPty((data, terminal) => {
    responder.handle(
      cachedLiveSnapshot(terminal).text,
      write,
      () => settledLiveSnapshot(terminal)?.text,
      { drawn: data !== undefined },
    );
  });
  const paint = async () => {
    emit(`\u001b[2J\u001b[H${tty(frame)}`);
    const settled = terminal.settled();
    await vi.advanceTimersByTimeAsync(0);
    await settled;
  };
  try {
    terminal.resize({ cols: 100, rows: 40 });
    vi.useFakeTimers();
    await paint();
    await vi.advanceTimersByTimeAsync(1);
    expect(write.mock.calls.flat()).toEqual(before);
    terminal.resize({ cols: 100, rows: 41 });
    await vi.advanceTimersByTimeAsync(600);
    expect(write.mock.calls.flat()).toEqual(before);
    await paint();
    expect(write.mock.calls.flat()).toEqual([...before, repeats]);
  } finally {
    responder.dispose();
    terminal.dispose();
  }
});
