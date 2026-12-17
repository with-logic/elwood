/** Late Codex echoes cannot authorize a newer physical Enter (C-API-73). */
import { expect, test } from "vitest";
import { DeferredRootStarts } from "../../src/codex/session/deferred-root-starts.ts";
import { codexPasteHint, ExpiredCodexPrompts } from "../../src/codex/session/expired-prompts.ts";
import { CodexNativeTurns } from "../../src/codex/session/native-turns.ts";
import { digestPrompt } from "../../src/core/input/prompt-digest.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

test("expired evidence is bounded and identical timeouts retain their earliest owner", () => {
  const expired = new ExpiredCodexPrompts();
  let current = 1;
  expect(expired.classify(digestPrompt("new"))).toBeUndefined();
  for (let generation = 1; generation <= 66; generation++)
    expired.remember(digestPrompt(String(generation)), () => current === generation);
  expired.remember(digestPrompt("1"), () => true);
  expect(expired.classify(digestPrompt("1"))).toBe("still_owned");
  current = 65;
  expect(expired.classify(digestPrompt("1"))).toBe("superseded");
  expect(expired.classify(digestPrompt("65"))).toBeUndefined();
  current = 67;
  expect(expired.classify(digestPrompt("66"))).toBe("superseded");
  expect(expired.classify(digestPrompt("unrelated"))).toBeUndefined();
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

test("deferred rollout starts are bounded and can only corroborate their own physical write", async () => {
  const ledger = new SubmissionLedger();
  const starts = new DeferredRootStarts(ledger);
  await ledger.forwardEnter(() => {});
  const first = ledger.current!;
  for (let i = 0; i < 65; i++) starts.remember(first, String(i));
  expect(starts.waiting).toBe(true);
  expect(starts.confirm(first, "64")).toBe(false);
  starts.remember(first, "previous");
  await ledger.forwardEnter(() => {});
  expect(starts.waiting).toBe(false);
  expect(starts.confirm(first, "previous")).toBe(false);
  const next = ledger.current!;
  starts.remember(next, "current");
  expect(starts.confirm(first, "previous")).toBe(false);
  expect(starts.confirm(next, "current")).toBe(true);
});

test("an unidentified physical Enter can hold input only while its generation is current", async () => {
  const ledger = new SubmissionLedger();
  const prompts = new ExpiredCodexPrompts();
  expect(prompts.unidentifiedEnter(ledger)).toBeUndefined();
  await ledger.forwardEnter(() => {});
  const firstDigest = digestPrompt("first");
  prompts.captureExpiry(ledger, firstDigest, codexPasteHint("first"), () => {})();
  expect(prompts.classify(firstDigest)).toBe("still_owned");
  expect(prompts.unidentifiedEnter(ledger)).toBe(ledger.current);
  await ledger.forwardEnter(() => {});
  expect(prompts.unidentifiedEnter(ledger)).toBeUndefined();
  const secondDigest = digestPrompt("second");
  const expire = prompts.captureExpiry(ledger, secondDigest, codexPasteHint("second"), () => {});
  prompts.confirmedEnter = ledger.current;
  expect(prompts.unidentifiedEnter(ledger)).toBeUndefined();
  expire();
  expect(prompts.classify(secondDigest)).toBeUndefined();
});

test("the bounded prefix and length filter preserves normalized and long-leading-whitespace candidates", async () => {
  const ledger = new SubmissionLedger();
  await ledger.forwardEnter(() => {});
  const prompts = new ExpiredCodexPrompts();
  const remember = (paste: string, canonical: string) =>
    prompts.captureExpiry(ledger, digestPrompt(canonical), codexPasteHint(paste), () => {})();
  expect(prompts.mayMatch("")).toBe(false);
  remember("\u0085\r\n test \r\n", "test");
  expect(prompts.mayMatch("test")).toBe(true);
  expect(prompts.mayMatch("best")).toBe(false);
  expect(prompts.mayMatch("t".repeat(1_000_000))).toBe(false);
  remember(`${" ".repeat(40)}next`, "next");
  expect(prompts.mayMatch("next")).toBe(true);
  expect(prompts.classify(digestPrompt("next"))).toBe("still_owned");
  expect(prompts.classify(digestPrompt("other"))).toBeUndefined();
});
