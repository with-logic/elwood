/** Only live Codex turn boundaries confirm submitted input (PRD §5.3, C-CODEX-30). */
import { afterEach, expect, test, vi } from "vitest";
import { CodexInputConfirmation } from "../../src/codex/session/input-confirmation.ts";

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers();
  const closing = new AbortController();
  const emitWarnings = vi.fn();
  const monitor = new CodexInputConfirmation({ elwoodSessionId: "s", closing, emitWarnings });
  const paste = (guidance = false, payload = "default") =>
    monitor.observePaste((_data, write) => write(), payload, guidance);
  const write = vi.fn<() => void>();
  return { closing, emitWarnings, monitor, paste, write };
}

test("C-CODEX-30 later native work cancels the deadline and guidance during a confirmed turn needs no new start", async () => {
  const { emitWarnings, monitor, paste, write } = setup();
  const first = paste();
  await first("\r", write);
  monitor.turnStarted();
  await paste(true)("\r", write);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).not.toHaveBeenCalled();
  monitor.turnEnded();
  const next = paste();
  await next("\r", write);
  await vi.advanceTimersByTimeAsync(4_000);
  await next("\r", write); // Recovery Enter retains the original deadline.
  await vi.advanceTimersByTimeAsync(1_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(4);
  monitor.turnStarted(); // Guidance may steer this confirmed turn.
  await paste(true)("\r", write);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
});

test("C-CODEX-30 failed writes, boundaries during Enter, and shutdown leave no deadline", async () => {
  const { closing, emitWarnings, monitor, paste, write } = setup();
  await expect(paste()("\r", () => Promise.reject(new Error("write")))).rejects.toThrow("write");
  const dispatch = Promise.withResolvers<void>();
  const pending = paste()("\r", () => dispatch.promise);
  monitor.turnEnded();
  dispatch.resolve();
  await pending;
  expect(vi.getTimerCount()).toBe(0);
  await paste()("\r", write);
  expect(vi.getTimerCount()).toBe(1);
  closing.abort();
  await paste()("\r", write);
  expect(vi.getTimerCount()).toBe(0);
  expect(emitWarnings).not.toHaveBeenCalled();
});

test("C-CODEX-30 a physical Enter has its own deadline across duplicate hook, render and rollout evidence", async () => {
  const { emitWarnings, monitor, paste, write } = setup();
  await paste()("\r", write);
  await paste()("\r", write);
  monitor.turnStarted();
  monitor.turnStarted({ turnId: "old", source: "hook", prompt: "default" });
  monitor.turnStarted({ turnId: "old", source: "rollout" });
  await paste()("\r", write);
  monitor.turnStarted({ turnId: "new", source: "rollout" });
  monitor.turnStarted();
  monitor.turnEnded();
  monitor.turnEnded();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
});

test("C-CODEX-30 an authenticated prompt echo confirms the matching physical Enter", async () => {
  const { emitWarnings, monitor, paste, write } = setup();
  await paste(false, "lost")("\r", write);
  await vi.advanceTimersByTimeAsync(1_000);
  await paste(false, " delivered ")("\r", write);
  monitor.turnStarted({ turnId: "external", source: "hook", prompt: "elsewhere" });
  monitor.turnStarted({ turnId: "second", source: "hook", prompt: "delivered" });
  await vi.advanceTimersByTimeAsync(4_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
});
