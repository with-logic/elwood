/** A forced prompt must never write into a native credential field (C-API-78). */
import { afterEach, expect, test, vi } from "vitest";
import { setupClaudeReceipt } from "../claude/session-delivery-fixture.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { signIn } from "../codex/sign-in-frames.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";
import { tty } from "../fixtures/trust-composer.ts";

afterEach(resetAdapters);

test.each([
  {
    agent: "claude",
    screen:
      "Authenticate your account at:\nhttps://claude.ai/oauth/x\nPaste code here if prompted > ",
  },
  { agent: "codex", screen: signIn },
] as const)("C-API-78 $agent force waits for a verified composer after a credential screen", async ({
  agent,
  screen,
}) => {
  const { session, pty } = await (agent === "claude"
    ? setupClaudeReceipt()
    : startCodexPromptSession());
  try {
    vi.useFakeTimers();
    const native = "\x1b[2J\x1b[H\x1b[?25h\x1b[?2004h";
    pty.emitData(native + tty(screen));
    await vi.advanceTimersByTimeAsync(100);
    const options = { inputTarget: "force", sendId: "forced-credential-test" } as const;
    const sent = session.sendPrompt("conversation text", options);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);

    pty.emitData(`${native}A frame with unfamiliar composer decorations`);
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
