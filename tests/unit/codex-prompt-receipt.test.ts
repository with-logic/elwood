/** Closing a Codex session during its Enter must leave no pending confirmation timer (C-API-73). */
import { expect, test, vi } from "vitest";
import { CodexPromptReceipt } from "../../src/core/delivery/codex-prompt-receipt.ts";

test("C-API-73 session closure during Enter releases the next waiter without accepting the prompt", async () => {
  const closing = new AbortController();
  const expire = vi.fn();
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
