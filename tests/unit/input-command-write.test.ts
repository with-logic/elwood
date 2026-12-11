/** Commands preserve dispatch errors and clear aborted staged input (C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import { commandEnterDelayMs, writeQueuedInput } from "../../src/core/input/index.ts";

afterEach(() => vi.useRealTimers());

test("C-API-56 a failed command preserves its dispatch error", async () => {
  vi.useFakeTimers();
  const reason = new Error("submission failed");
  const sendInput = vi
    .fn()
    .mockImplementationOnce(() => undefined)
    .mockImplementationOnce(() => {
      throw reason;
    });
  const writing = writeQueuedInput({ sendInput }, "/compact", "command");
  const rejected = expect(writing).rejects.toBe(reason);
  await vi.advanceTimersByTimeAsync(commandEnterDelayMs);
  await rejected;
  expect(sendInput.mock.calls).toEqual([["/compact"], ["\r"]]);
});

test("C-API-56 cancellation clears the staged command and skips Enter", async () => {
  vi.useFakeTimers();
  const cancel = new AbortController();
  const reason = new Error("cancelled");
  const sendInput = vi.fn();
  const writing = writeQueuedInput({ sendInput }, "/compact", "command", undefined, cancel.signal);
  const rejected = expect(writing).rejects.toBe(reason);
  await vi.advanceTimersByTimeAsync(1);
  expect(sendInput.mock.calls).toEqual([["/compact"]]);
  cancel.abort(reason);
  await rejected;
  expect(sendInput.mock.calls).toEqual([["/compact"], ["\x15\x0b"]]);
});
