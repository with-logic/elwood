/** Claude 2.1.332's post-Stop offer can receive a keystroke before its first paint (C-ATTN-10). */
import { afterEach, expect, test, vi } from "vitest";
import type { ClaudeSessionApi } from "../../src/index.ts";
import { idleScreen, offerOnScreen, offerScreen, offerText } from "../fixtures/offer-frames.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";
import { advanceUntil } from "../helpers/advance-until.ts";
import { inTurn } from "./auto-mode-turn.ts";

afterEach(resetAdapters);

// A report-length multiline paste exercises the same composer path as the live capture.
const prompt = [
  "Check the following items and reply with exactly OK.",
  "The first item describes the session before the offer appeared.",
  "The second item identifies the selected menu entry.",
  "The third item records the state of the composer.",
  "The fourth item records the time of the last repaint.",
  "Do not use tools.",
].join("\n");
const paste = `\u001b[200~${prompt}\u001b[201~`;
const esc = "\u001b";
const down = "\u001b[B";

function observations(live: ClaudeSessionApi) {
  const prompts: string[] = [];
  const attention: string[] = [];
  const answers: string[] = [];
  live.on("hook", (hook) => {
    if (hook.hook_event_name === "UserPromptSubmit") prompts.push(hook.prompt);
  });
  live.on("activity", (event) => {
    if (event.kind === "attention") attention.push(event.label);
    if (event.kind === "startup_prompt") answers.push(event.label);
  });
  return { prompts, attention, answers };
}

test.each([
  { label: "queued during the turn", atReady: false, lagMs: 1_500, observerThrows: false },
  { label: "queued at ready", atReady: true, lagMs: 1_500, observerThrows: false },
  {
    label: "queued at ready with a throwing observer",
    atReady: true,
    lagMs: 70,
    observerThrows: true,
  },
])("C-ATTN-10 C-CLAUDE-27 the offer receives only Escape before a follow-up ($label)", async ({
  atReady,
  lagMs,
  observerThrows,
}) => {
  const { live, hooks, pty, teardown } = await inTurn();
  try {
    const seen = observations(live);
    if (observerThrows)
      live.on("status", ({ status }) => {
        if (status === "ready") throw new Error("status observer failed");
      });
    let sending: Promise<void> | undefined;
    const send = () => {
      sending = live.sendMessage(prompt);
      void sending.catch(() => undefined);
    };
    const off = live.on("status", ({ status }) => {
      if (atReady && status === "ready" && sending === undefined) send();
    });
    if (!atReady) send();
    await hooks.stop("turn-1", "OK");
    off();
    expect(sending).toBeDefined();
    await vi.advanceTimersByTimeAsync(lagMs);
    expect(pty.writes).toEqual([]);
    pty.emitData(offerOnScreen);
    await advanceUntil(() => pty.writes.includes(esc), { timeoutMs: 3_000 });
    expect(live.status).toBe("blocked");
    expect(pty.writes).toEqual([esc]);
    expect(seen.answers).toEqual([]);
    pty.emitData(idleScreen);
    await advanceUntil(() => pty.writes.includes("\r"), { timeoutMs: 3_000 });
    await sending;
    await hooks.submit("turn-2", prompt);
    await hooks.stop("turn-2", "OK");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(seen.prompts).toEqual([prompt]);
    expect(seen.answers).toEqual(["auto_mode_setup"]);
    expect(pty.writes).toEqual([esc, paste, "\r"]);
  } finally {
    await teardown();
  }
});

test("C-ATTN-09 C-CLAUDE-27 a human-owned offer holds the whole message until manual Escape", async () => {
  const { live, hooks, pty, teardown } = await inTurn();
  try {
    const seen = observations(live);
    await hooks.stop("turn-1", "OK");
    pty.emitData(offerOnScreen);
    await advanceUntil(() => live.status === "blocked");
    await live.sendKeys(down);
    const moved = offerText.replace("❯ 1. Yes", "  1. Yes").replace("  2. Not now", "❯ 2. Not now");
    pty.emitData(offerScreen(moved, "\u001b[33;3H"));
    let resolved = false;
    const sending = live.sendMessage(prompt).then(() => {
      resolved = true;
    });
    void sending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(live.terminal.snapshot().text).toContain("❯ 2. Not now");
    expect(live.status).toBe("blocked");
    expect(seen.attention).toContain("claude-auto-mode-offer");
    expect(resolved).toBe(false);
    expect(pty.writes).toEqual([down]);
    expect(seen.answers).toEqual([]);
    await live.sendKeys(esc);
    pty.emitData(idleScreen);
    await advanceUntil(() => pty.writes.includes("\r"), { timeoutMs: 3_000 });
    await sending;
    await hooks.submit("turn-2", prompt);
    await hooks.stop("turn-2", "OK");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(pty.writes).toEqual([down, esc, paste, "\r"]);
    expect(seen.prompts).toEqual([prompt]);
    expect(seen.answers).toEqual([]);
  } finally {
    await teardown();
  }
});
