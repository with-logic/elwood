/** Late Codex echoes cannot authorize a newer physical Enter (C-API-73). */
import { expect, test } from "vitest";
import { ExpiredCodexPrompts } from "../../src/codex/session/expired-prompts.ts";
import { CodexNativeTurns } from "../../src/codex/session/native-turns.ts";
import { digestPrompt } from "../../src/core/input/prompt-digest.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

test("expired evidence is bounded and identical timeouts retain their earliest owner", () => {
  const expired = new ExpiredCodexPrompts();
  let current = 1;
  expect(expired.mayBelongToEarlierEnter("new")).toBe(false);
  for (let generation = 1; generation <= 66; generation++)
    expired.remember(digestPrompt(String(generation)), () => current === generation);
  expired.remember(digestPrompt("1"), () => true);
  expect(expired.mayBelongToEarlierEnter("1")).toBe(false);
  current = 65;
  expect(expired.mayBelongToEarlierEnter("1")).toBe(true);
  expect(expired.mayBelongToEarlierEnter("65")).toBe(false);
  current = 67;
  expect(expired.mayBelongToEarlierEnter("66")).toBe(true);
  expect(expired.mayBelongToEarlierEnter("unrelated")).toBe(false);
});

test("an expired echo revokes an early rollout alias and a Stop already in flight", async () => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  await ledger.forwardEnter(() => {});
  turns.started("late", ledger.current);
  const delayedStop = turns.captureStop("late");
  turns.disown("late");
  expect(delayedStop()).toBe(false);
  expect(turns.resolveLiveOwner("late")).toBeUndefined();
  turns.submitted("actual", ledger.current);
  expect(turns.resolveLiveOwner("actual")).toBe(ledger.current);

  await ledger.forwardEnter(() => {
    turns.submitted("provisional", ledger.pendingEnter);
    turns.disown("provisional");
  });
  expect(turns.resolveLiveOwner("provisional")).toBeUndefined();
  expect(turns.captureStop("provisional")()).toBe(false);
});
