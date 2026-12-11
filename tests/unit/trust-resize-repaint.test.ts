/** Trust keys already sent need a native redraw after a resize reread (C-PTY-09). */
import { afterEach, expect, test, vi } from "vitest";
import { codexNumberedRetry } from "../../src/codex/trust-retry.ts";
import { TrustPromptResponder } from "../../src/core/trust/responder.ts";
import { newEpisode, noteFrame } from "../../src/core/trust/types.ts";
import { trustView } from "../../src/core/trust/view.ts";
import {
  cachedLiveSnapshot,
  repaintGeneration,
  settledLiveSnapshot,
} from "../../src/terminal/cursor.ts";
import { claudeTrust, clearanceFor, codexTrust, tty } from "../fixtures/trust-composer.ts";
import { setupTerminalPty } from "../helpers/terminal-pty.ts";

afterEach(() => vi.useRealTimers());

const trustGates = [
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
] as const;

test.each(
  trustGates.flatMap((gate) => [
    { ...gate, output: "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h", kind: "mouse modes" },
    { ...gate, output: "\u200B", kind: "zero-width formatting" },
  ]),
)("C-PTY-09 $agent does not repeat a trust key after resize $kind", async ({
  agent,
  frame,
  before,
  repeats,
  output,
}) => {
  const write = vi.fn<(input: string) => void>();
  const evidence: boolean[] = [];
  const hooks = agent === "codex" ? { numberedRetry: codexNumberedRetry } : {};
  const responder = new TrustPromptResponder(agent, clearanceFor(agent), true, hooks);
  const { terminal, emit } = setupTerminalPty((data, terminal, drawn) => {
    if (output === data) evidence.push(drawn);
    responder.handle(
      cachedLiveSnapshot(terminal).text,
      write,
      () => settledLiveSnapshot(terminal)?.text,
      { drawn, resizeGeneration: repaintGeneration(terminal) },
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
    emit(output);
    await vi.advanceTimersByTimeAsync(600);
    expect(write.mock.calls.flat()).toEqual(before);
    expect(evidence).toEqual([false]);
    await paint();
    expect(write.mock.calls.flat()).toEqual([...before, repeats]);
  } finally {
    responder.dispose();
    terminal.dispose();
  }
});

test("C-PTY-09 a resize invalidates an earlier draw even when its gate is unchanged", () => {
  const frame = `${claudeTrust}\n❯ Yes, I trust this folder\n  No, exit`;
  const view = trustView(frame, "claude", clearanceFor("claude"));
  if (view.kind !== "candidate") throw new Error("Expected a trusted fixture.");
  const episode = newEpisode(view, false, undefined);
  noteFrame(episode, { drawn: true, resizeGeneration: 1 });
  noteFrame(episode, { drawn: false, resizeGeneration: 1 });
  expect(episode.phase.writeEvidence).toBe("drawn");
  noteFrame(episode, { drawn: false, resizeGeneration: 2 });
  expect(episode.phase.writeEvidence).toBe("reread");
});
