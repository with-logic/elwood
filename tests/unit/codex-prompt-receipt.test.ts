/** Closing a Codex session during its Enter must leave no pending confirmation timer (C-API-73). */
import { expect, test, vi } from "vitest";
import { CodexPromptReceipt } from "../../src/codex/session/prompt-receipt.ts";

test("C-API-73 session closure during Enter releases the next waiter without accepting the prompt", async () => {
  const closing = new AbortController();
  const expire = vi.fn(() => vi.fn());
  const receipt = new CodexPromptReceipt(vi.fn(), closing.signal, expire);
  const before = vi.fn();
  // A writer without physical paste metadata can still run its caller's Enter callback.
  receipt.capture(before)("input");
  expect(before).toHaveBeenCalledExactlyOnceWith("input", undefined);
  closing.abort();
  receipt.submitted();
  await expect(receipt.accepted(new AbortController().signal)).resolves.toBe(false);
  expect(expire).not.toHaveBeenCalled();
});

test("C-API-73 closing after Enter wakes an armed waiter and cancels expiry", async () => {
  vi.useFakeTimers();
  try {
    const closing = new AbortController();
    const expire = vi.fn();
    const receipt = new CodexPromptReceipt(vi.fn(), closing.signal, () => expire);
    receipt.submitted();
    const accepted = receipt.accepted(new AbortController().signal);
    closing.abort();
    await expect(accepted).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(expire).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
