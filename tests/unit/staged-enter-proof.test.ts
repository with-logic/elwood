/** The held Enter proof is required even without an outer queue signal (C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import { writeQueuedInput } from "../../src/core/input/index.ts";
import { writeStagedEnter } from "../../src/core/input/staged-enter.ts";

afterEach(() => vi.useRealTimers());

test("C-API-56 uses the held draft signal when there is no outer queue", async () => {
  vi.useFakeTimers();
  const draft = new AbortController();
  const terminal = { sendInput: vi.fn() };
  const held = {
    signal: draft.signal,
    hold: vi.fn(),
    verify: vi.fn(() => true),
    cleanupEvidence: () => undefined,
    dispose: vi.fn(),
  };
  const write = () => terminal.sendInput("\r");
  const sending = writeStagedEnter(
    terminal,
    undefined,
    { queue: undefined, rawAware: undefined },
    held,
    undefined,
    150,
    write,
  );
  await vi.advanceTimersByTimeAsync(150);
  await sending;
  expect(held.verify).toHaveBeenCalledOnce();
  expect(terminal.sendInput).toHaveBeenCalledExactlyOnceWith("\r");
});

test.each([
  true,
  false,
])("C-API-56 a failed paste write releases its optional draft observer (%s)", async (observed) => {
  const failure = new Error("physical paste failed");
  const terminal = { sendInput: vi.fn(() => Promise.reject(failure)) };
  const held = {
    signal: new AbortController().signal,
    hold: vi.fn(),
    verify: vi.fn(() => true),
    cleanupEvidence: () => undefined,
    dispose: vi.fn(),
  };
  await expect(
    writeQueuedInput(terminal, "input", "pasted_input", {
      captureHeldPaste: () => (observed ? held : undefined),
      snapshot: () => "",
      staged: () => false,
    }),
  ).rejects.toBe(failure);
  expect(held.dispose).toHaveBeenCalledTimes(observed ? 1 : 0);
  expect(held.verify).not.toHaveBeenCalled();
});
