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

test("C-API-73 an early physical match releases independently of its untracked receipt", async () => {
  const published = Promise.withResolvers<unknown>();
  const closing = new AbortController();
  const expiry = vi.fn(() => vi.fn());
  const receipt = new CodexPromptReceipt(published.resolve, closing.signal, expiry);
  receipt.confirmNative();
  await expect(receipt.accepted(closing.signal)).resolves.toBe(true);
  await receipt.publishAfter(Promise.resolve());
  await expect(published.promise).resolves.toEqual({ outcome: "unconfirmed", reason: "untracked" });
  receipt.submitted();
  expect(expiry).not.toHaveBeenCalled();
});

test("C-API-73 an echo cannot re-open a retired send's receipt", async () => {
  vi.useFakeTimers();
  try {
    const closing = new AbortController();
    const receipt = new CodexPromptReceipt(vi.fn(), closing.signal, () => () => {});
    receipt.submitted();
    receipt.track();
    receipt.retire();
    await receipt.publishAfter(Promise.resolve());
    await vi.advanceTimersByTimeAsync(5000);
    receipt.confirmNative();
    await expect(receipt.accepted(closing.signal)).resolves.toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("C-API-73 a matching submit releases a rejected send's successor without a delivery event", async () => {
  const published = vi.fn();
  const closing = new AbortController();
  const receipt = new CodexPromptReceipt(published, closing.signal, () => () => {});
  receipt.submitted();
  await expect(
    receipt.publishAfter(Promise.reject(new Error("stopped after Enter"))),
  ).rejects.toThrow("stopped after Enter");
  expect(receipt.originalSendResolved()).toBe(false);
  receipt.confirmNative();
  await expect(receipt.accepted(closing.signal)).resolves.toBe(true);
  expect(published).not.toHaveBeenCalled();
});

test("C-API-73 a resolved physical send permits the retained-draft recovery check", async () => {
  const receipt = new CodexPromptReceipt(vi.fn(), new AbortController().signal, () => () => {});
  const sent = Promise.withResolvers<void>();
  const result = receipt.publishAfter(sent.promise);
  expect(receipt.originalSendResolved()).toBe(false);
  sent.resolve();
  await result;
  expect(receipt.originalSendResolved()).toBe(true);
});
