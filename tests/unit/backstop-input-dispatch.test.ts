/** Only a successful first Enter starts the confirmation deadline (PRD §5.3, §5.7, C-API-77). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { pasteSettleDelayMs, writeQueuedInput } from "../../src/core/input/index.ts";
import { backstopInputConfirmMs } from "../../src/core/warnings/backstop-input.ts";
import { prompt, watched } from "./backstop-input-harness.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test.each([
  "throw",
  "reject",
  "beforeEnter",
] as const)("C-API-77 a %s during first Enter propagates without a warning or a remaining listener", async (failure) => {
  const { guard, handlers, emitWarnings } = watched();
  const error = new Error("Enter failed");
  const fail = () => {
    throw error;
  };
  const sendInput = vi.fn((data: string | Uint8Array) => {
    if (data !== "\r") return;
    if (failure === "reject") return Promise.reject(error);
    return fail();
  });
  const sent = writeQueuedInput(
    { sendInput },
    "hello",
    "pasted_input",
    guard,
    undefined,
    undefined,
    undefined,
    failure === "beforeEnter" ? fail : undefined,
  );
  const rejected = expect(sent).rejects.toBe(error);
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
  await rejected;
  expect(sendInput).toHaveBeenCalledTimes(failure === "beforeEnter" ? 1 : 2);
  vi.advanceTimersByTime(backstopInputConfirmMs);
  expect(emitWarnings).not.toHaveBeenCalled();
  expect(handlers.size).toBe(0);
});

test("C-API-77 a pending Enter starts its deadline only when its write succeeds", async () => {
  const { guard, handlers, emitWarnings } = watched();
  const write = Promise.withResolvers<void>();
  const sent = writeQueuedInput(
    {
      sendInput: (data) => (data === "\r" ? write.promise : undefined),
    },
    "hello",
    "pasted_input",
    guard,
  );
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
  expect(handlers.size).toBe(1);
  vi.advanceTimersByTime(backstopInputConfirmMs);
  expect(emitWarnings).not.toHaveBeenCalled();
  write.resolve();
  await sent;
  vi.advanceTimersByTime(backstopInputConfirmMs - 1);
  expect(emitWarnings).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(emitWarnings).toHaveBeenCalledOnce();
  expect(handlers.size).toBe(0);
});

test("C-API-77 an echo during the write confirms the paste and recovery cannot start another watch", async () => {
  const { guard, hook, handlers, emitWarnings } = watched({ staged: () => true });
  let enters = 0;
  const sent = writeQueuedInput(
    {
      sendInput: (data) => {
        if (data === "\r" && ++enters === 1) hook(prompt("hello"));
      },
    },
    "hello",
    "pasted_input",
    guard,
  );
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
  await sent;
  await vi.advanceTimersByTimeAsync(backstopInputConfirmMs + 5_000);
  expect(enters).toBeGreaterThan(1);
  expect(handlers.size).toBe(0);
  expect(emitWarnings).not.toHaveBeenCalled();
});

test.each([
  "resolves",
  "rejects",
] as const)("C-API-77 closing during the Enter write prevents a deadline after it %s", async (outcome) => {
  const { guard, session, handlers, emitWarnings } = watched();
  const write = Promise.withResolvers<void>();
  const sent = writeQueuedInput(
    {
      sendInput: (data) => (data === "\r" ? write.promise : undefined),
    },
    "hello",
    "pasted_input",
    guard,
  );
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
  session.closing.abort();
  expect(handlers.size).toBe(0);
  if (outcome === "resolves") {
    write.resolve();
    await sent;
  } else {
    const error = new Error("PTY closed");
    write.reject(error);
    await expect(sent).rejects.toBe(error);
  }
  vi.advanceTimersByTime(backstopInputConfirmMs);
  expect(emitWarnings).not.toHaveBeenCalled();
});
