/** A forced prompt must never write into a native credential field (C-API-78). */
import { afterEach, expect, test, vi } from "vitest";
import { setupClaudeReceipt } from "../claude/session-delivery-fixture.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { signIn } from "../codex/sign-in-frames.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

afterEach(resetAdapters);

const credential = capturedFrame("claude-2.1.346/login/authorization-code-64");

test.each([
  { agent: "claude", screen: credential, firstRedraw: false, case: "unwrapped code entry" },
  {
    agent: "claude",
    screen: credential.replace("Paste code here", "Paste code\n here"),
    firstRedraw: false,
    case: "wrapped code entry",
  },
  { agent: "claude", screen: credential, firstRedraw: true, case: "idle credential redraw" },
  { agent: "codex", screen: signIn, firstRedraw: false, case: "sign-in" },
] as const)("C-API-78 $agent force waits for a verified composer after $case", async ({
  agent,
  screen,
  firstRedraw,
}) => {
  const { session, pty } = await (agent === "claude"
    ? setupClaudeReceipt()
    : startCodexPromptSession());
  try {
    vi.useFakeTimers();
    const native = "\x1b[2J\x1b[H\x1b[?25h\x1b[?2004h";
    pty.emitData(native + tty(screen));
    await vi.advanceTimersByTimeAsync(100);
    const repaint = `${native}A frame with unfamiliar composer decorations`;
    if (firstRedraw) {
      pty.emitData(repaint);
      await vi.advanceTimersByTimeAsync(100);
    }
    const options = { inputTarget: "force", sendId: "forced-credential-test" } as const;
    const sent = session.sendPrompt("conversation text", options);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);

    pty.emitData(repaint);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);
    pty.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual(["\x1b[200~conversation text\x1b[201~", "\r"]);
    await sent;
  } finally {
    vi.useRealTimers();
  }
});

const nativeFrame = "\x1b[2J\x1b[H\x1b[?25h\x1b[?2004h";
const latePrompt = { inputTarget: "force" } as const;

test("C-API-78 a credential render retains its hold when the next PTY frame arrives before settlement", async () => {
  const { session, pty } = await setupClaudeReceipt();
  const repaint = `${nativeFrame}An unfamiliar redraw over the authorization field`;
  const receivedSuccessor = vi.fn();
  const parser = session.terminal.xterm.parser.registerCsiHandler(
    { prefix: "?", final: "h" },
    (params) => {
      if (params[0] !== 8888) return false;
      receivedSuccessor();
      pty.emitData(repaint);
      return true;
    },
  );
  try {
    vi.useFakeTimers();
    // Inject the second real PTY batch while xterm is parsing the first, before the
    // first batch can be published as a settled frame.
    pty.emitData(`${nativeFrame}${tty(credential)}\x1b[?8888h`);
    await vi.advanceTimersByTimeAsync(300);
    expect(receivedSuccessor).toHaveBeenCalledOnce();
    expect(session.terminal.snapshot().text).toContain("An unfamiliar redraw");
    const sent = session.sendPrompt("overlapped credential replay", latePrompt);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);
    pty.emitData(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(300);
    await sent;
    expect(pty.writes).toEqual(["\x1b[200~overlapped credential replay\x1b[201~", "\r"]);
  } finally {
    parser.dispose();
    vi.useRealTimers();
  }
});

test.each([
  { agent: "claude", setup: setupClaudeReceipt, screen: credential, labels: ["Paste code here"] },
  {
    agent: "codex",
    setup: startCodexPromptSession,
    screen: signIn,
    labels: ["Welcome to Codex, OpenAI's", "Sign in with ChatGPT"],
  },
] as const)("C-API-78 $agent force holds on a credential label wrapping inside a word", async ({
  agent,
  setup,
  screen,
  labels,
}) => {
  const { session, pty } = await setup();
  const { cols } = session.terminal.size;
  const wrapped = screen
    .trimEnd()
    .split("\n")
    .map((line) => {
      const label = labels.find((candidate) => line.includes(candidate));
      return label ? " ".repeat(cols - 3) + line.slice(line.indexOf(label)) : line;
    })
    .join("\n");
  try {
    vi.useFakeTimers();
    pty.emitData(nativeFrame + tty(wrapped));
    await vi.advanceTimersByTimeAsync(500);
    const { length } = session.terminal.snapshot().lines;
    expect(
      Array.from(
        { length },
        (_, row) => session.terminal.xterm.buffer.active.getLine(row)?.isWrapped,
      ).filter(Boolean),
    ).toHaveLength(labels.length);
    const sent = session.sendPrompt("soft-wrapped credential replay", latePrompt);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);
    pty.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(300);
    await sent;
    expect(pty.writes).toEqual(["\x1b[200~soft-wrapped credential replay\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
  }
});
