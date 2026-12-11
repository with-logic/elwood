/** Deadline diagnostics for an allowlisted trust prompt that stays unreadable (C-ATTN-15). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { claudeTrustClearance } from "../../src/claude/screen-table.ts";
import { gateBudgetMs } from "../../src/core/trust/deadline.ts";
import { TrustPromptResponder } from "../../src/core/trust/responder.ts";
import { createUnverifiedTrustReporter } from "../../src/core/warnings/autotrust.ts";
import { claudeComposer, claudeTrust } from "../fixtures/trust-composer.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const invalidFooter = `${claudeTrust}\n1. Yes\n2. No\nchanged footer`;
const noAffirmative = `${claudeTrust}\n1. No`;
const native = `${claudeTrust}\n1. Yes\n2. No`;

test("C-ATTN-15 the deadline reports the latest failed trust check, once per gate episode", async () => {
  const emitWarnings = vi.fn();
  const responder = new TrustPromptResponder("claude", claudeTrustClearance, true, {
    onUnverified: createUnverifiedTrustReporter("session", { emitWarnings }),
  });
  let frame = invalidFooter;
  const write = vi.fn();
  const paint = (next: string) => {
    frame = next;
    responder.handle(frame, write, () => frame);
  };
  paint(frame);
  await vi.advanceTimersByTimeAsync(4_000);
  paint(noAffirmative);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(emitWarnings).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({
      check: "trust_affirmative_option",
      message: expect.stringContaining("an affirmative option"),
    }),
  ]);
  expect(write).not.toHaveBeenCalled();
  // A verified choice rearms the same episode. Losing it again before the bound
  // must not duplicate the diagnostic, even when the footer now fails instead.
  paint(native);
  paint(invalidFooter);
  await vi.advanceTimersByTimeAsync(gateBudgetMs);
  expect(emitWarnings).toHaveBeenCalledOnce();
  paint(claudeComposer);
  paint(invalidFooter);
  await vi.advanceTimersByTimeAsync(gateBudgetMs);
  expect(emitWarnings).toHaveBeenCalledTimes(2);
  expect(emitWarnings).toHaveBeenLastCalledWith([
    expect.objectContaining({ check: "trust_prompt_wording" }),
  ]);
});

test("C-ATTN-15 caller takeover before the trust deadline suppresses the automation warning", async () => {
  const report = vi.fn();
  const responder = new TrustPromptResponder("claude", claudeTrustClearance, true, {
    onUnverified: report,
  });
  responder.handle(invalidFooter, vi.fn());
  responder.callerInput();
  await vi.advanceTimersByTimeAsync(gateBudgetMs);
  expect(responder.humanOwnedPrompt).toBe("workspace_trust");
  expect(report).not.toHaveBeenCalled();
});
