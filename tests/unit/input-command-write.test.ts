/** Commands preserve dispatch errors and clear aborted staged input (C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import type { InputTerminal } from "../../src/core/input/abort.ts";
import { commandEnterDelayMs, writeQueuedInput } from "../../src/core/input/index.ts";

afterEach(() => vi.useRealTimers());

test("C-API-76 the command target is rechecked for text and excluded for its picker Enter", async () => {
  vi.useFakeTimers();
  const sendInput = vi.fn<InputTerminal["sendInput"]>();
  let blocked = true;
  const writing = writeQueuedInput({ sendInput }, "/model", "command", {
    prepareStaged: () => () => false,
    blockedForCommand: () => blocked,
    beforeCommand: () => {
      blocked = true;
    },
  });
  await vi.advanceTimersByTimeAsync(500);
  expect(sendInput).not.toHaveBeenCalled();
  blocked = false;
  await vi.advanceTimersByTimeAsync(500);
  await writing;
  expect(sendInput.mock.calls).toEqual([["/model"], ["\r"]]);
});

test.each([
  false,
  true,
])("C-API-56 a failed command preserves the error and clears only on cancellation (%s)", async (cancel) => {
  vi.useFakeTimers();
  const signal = new AbortController();
  const reason = new Error("submission failed");
  const sendInput = vi.fn((key: unknown) => {
    if (key === "\r") throw reason;
  });
  const writing = writeQueuedInput({ sendInput }, "/compact", "command", undefined, signal.signal);
  const rejected = expect(writing).rejects.toBe(reason);
  await vi.advanceTimersByTimeAsync(1);
  expect(sendInput.mock.calls).toEqual([["/compact"]]);
  if (cancel) signal.abort(reason);
  await vi.advanceTimersByTimeAsync(commandEnterDelayMs);
  await rejected;
  expect(sendInput.mock.calls).toEqual([["/compact"], [cancel ? "\x15\x0b" : "\r"]]);
});
