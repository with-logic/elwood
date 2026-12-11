/** Reuse the normalized facade paste for just its physical submission (PRD §5.7/§5.8). */
import { expect, test, vi } from "vitest";
import { codexTurnIdentity, registerCodexTurnReaders } from "../../src/codex/accepted-turn.ts";
import { pasteSettleDelayMs, writeQueuedInput } from "../../src/core/input/index.ts";
import type { PreparedPaste } from "../../src/core/input/paste-guard.ts";
import { digestPrompt } from "../../src/core/input/prompt-digest.ts";
import { acceptanceSignalForSession } from "../../src/core/simple/acceptance-signal.ts";
import { TurnIdentity } from "../../src/core/simple/turn-identity.ts";

import { prompt, watched } from "./backstop-input-harness.ts";

test("C-API-48 the facade shares the digest of its physical Enter's normalized text", () => {
  const prepared: PreparedPaste = {};
  const identity = new TurnIdentity({}, codexTurnIdentity);
  identity.beforeEnter("   first\r\nsecond\n", prepared);
  expect(prepared.normalizedPromptDigest).toBe(digestPrompt("first\nsecond"));
  const hook = { hook_event_name: "UserPromptSubmit", prompt: "first\nsecond", turn_id: "turn" };
  expect(identity.observe(hook)).toBe(true);
});

test("C-API-77 the backstop confirms the facade paste without normalizing it twice", async () => {
  const { session, guard, hook, handlers } = watched();
  registerCodexTurnReaders(session);
  const identity = new TurnIdentity(session, codexTurnIdentity);
  const fallback = vi.spyOn(acceptanceSignalForSession(session), "pastedDigest");
  vi.useFakeTimers();
  try {
    const sent = writeQueuedInput(
      { sendInput() {} },
      "  one\rtwo ",
      "pasted_input",
      guard,
      undefined,
      undefined,
      undefined,
      identity.beforeEnter,
    );
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    await sent;
    expect(handlers.size).toBe(1);
    hook(prompt("one\ntwo"));
    expect(handlers.size).toBe(0);
    expect(fallback).not.toHaveBeenCalled();
  } finally {
    fallback.mockRestore();
    vi.useRealTimers();
  }
});
