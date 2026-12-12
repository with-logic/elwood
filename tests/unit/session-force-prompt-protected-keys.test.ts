/** Each forced write waits while a recognized native prompt could take its keys (C-API-78). */
import { afterEach, expect, test, vi } from "vitest";
import { setupClaudeReceipt } from "../claude/session-delivery-fixture.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

afterEach(resetAdapters);

const screen = "\x1b[2J\x1b[H\x1b[?25h\x1b[?2004h";
const unfamiliar = `${screen}An unfamiliar native input surface`;
const prompt = "one deliberate prompt";
const paste = `\x1b[200~${prompt}\x1b[201~`;
const force = { inputTarget: "force" } as const;

test.each([
  {
    agent: "claude",
    setup: setupClaudeReceipt,
    offer: capturedFrame("claude-2.1.339/startup/terminal-setup-100"),
    automaticWrites: [],
  },
  {
    agent: "codex",
    setup: startCodexPromptSession,
    offer: capturedFrame("codex-0.172.0/update/offer-standalone-100x30"),
    automaticWrites: ["2"], // The existing updater skips the offer.
  },
] as const)("C-API-78 $agent force holds on the native setup or update offer through redraw", async ({
  agent,
  setup,
  offer,
  automaticWrites,
}) => {
  const { session, pty } = await setup();
  try {
    vi.useFakeTimers();
    pty.emitData(screen + tty(offer));
    await vi.advanceTimersByTimeAsync(100);
    const sent = session.sendPrompt(prompt, force);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual(automaticWrites);
    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual(automaticWrites);
    pty.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(500);
    await sent;
    expect(pty.writes).toEqual([...automaticWrites, paste, "\r"]);
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  {
    agent: "claude",
    setup: setupClaudeReceipt,
    credential: capturedFrame("claude-2.1.346/login/authorization-code-64"),
  },
  {
    agent: "codex",
    setup: startCodexPromptSession,
    credential: capturedFrame("codex-0.174.0/startup/api-key-page-detected-70"),
  },
] as const)("C-API-78 $agent force holds Enter if a credential screen appears after paste", async ({
  agent,
  setup,
  credential,
}) => {
  const { session, pty } = await setup();
  try {
    vi.useFakeTimers();
    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(100);
    const sent = session.sendPrompt(prompt, force);
    void sent.catch(() => undefined);
    await vi.waitFor(() => expect(pty.writes).toEqual([paste]));

    pty.emitData(screen + tty(credential));
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([paste]);
    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([paste]);
    pty.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(500);
    await sent;
    expect(pty.writes).toEqual([paste, "\r"]);
  } finally {
    vi.useRealTimers();
  }
});
