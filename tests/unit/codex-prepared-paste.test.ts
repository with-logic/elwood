/** Reuse the normalized facade paste for just its physical submission (PRD §5.7/§5.8). */
import { expect, test } from "vitest";
import { codexTurnIdentity } from "../../src/codex/accepted-turn.ts";
import type { PreparedPaste } from "../../src/core/input/paste-guard.ts";
import { digestPrompt } from "../../src/core/input/prompt-digest.ts";
import { TurnIdentity } from "../../src/core/simple/turn-identity.ts";

test("C-API-48 the facade shares the digest of its physical Enter's normalized text", () => {
  const prepared: PreparedPaste = {};
  const identity = new TurnIdentity({}, codexTurnIdentity);
  identity.beforeEnter("   first\r\nsecond\n", prepared);
  expect(prepared.normalizedPromptDigest).toBe(digestPrompt("first\nsecond"));
  const hook = { hook_event_name: "UserPromptSubmit", prompt: "first\nsecond", turn_id: "turn" };
  expect(identity.observe(hook)).toBe(true);
});
