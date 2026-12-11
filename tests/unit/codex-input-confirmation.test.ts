/** Only live Codex turn boundaries confirm submitted input (PRD §5.3, C-CODEX-30). */
import { afterEach, expect, test, vi } from "vitest";
import { registerCodexTurnReaders } from "../../src/codex/accepted-turn.ts";
import { CodexInputConfirmation } from "../../src/codex/session/input-confirmation.ts";
import {
  createAcceptanceSignal,
  registerAcceptanceSignal,
} from "../../src/core/simple/acceptance-signal.ts";

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers();
  const closing = new AbortController();
  const emitWarnings = vi.fn();
  const session = {
    elwoodSessionId: "s",
    closing,
    emitWarnings,
    stopCompletion: { enteredFromLiveStop: false },
  };
  registerCodexTurnReaders(session);
  const monitor = new CodexInputConfirmation(session);
  const paste = (guidance = false, payload = "default") =>
    monitor.observePaste((_data, write) => write(), payload, guidance);
  const write = vi.fn<() => void>();
  return { closing, emitWarnings, session, monitor, paste, write };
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

test("C-CODEX-30 only a successful physical Enter supersedes an active rollout turn", async () => {
  const { monitor, paste, write } = setup();
  monitor.turnStarted({ turnId: "prior", source: "rollout" });
  await paste(true)("\r", write);
  expect(monitor.awaitsSuccessor).toBe(false);
  await expect(paste()("\r", () => Promise.reject(new Error("write")))).rejects.toThrow("write");
  expect(monitor.awaitsSuccessor).toBe(false);
  await paste(false, "next")("\r", write);
  monitor.turnEnded();
  await vi.advanceTimersByTimeAsync(5_000);
  monitor.turnStarted({ turnId: "external", source: "hook", prompt: "other" });
  expect(monitor.awaitsSuccessor).toBe(true);
  monitor.turnStarted({ turnId: "next", source: "hook", prompt: "next" });
  expect(monitor.awaitsSuccessor).toBe(false);
});

test("C-CODEX-30 the registered acceptance signal hashes only tracked physical pastes", async () => {
  const { session, monitor, paste, write } = setup();
  const pastedDigest = vi.fn((payload: string) => payload);
  const submittedDigest = vi.fn(() => "second");
  registerAcceptanceSignal(
    session,
    createAcceptanceSignal((text) => text, undefined, { pastedDigest, submittedDigest }),
  );
  monitor.turnStarted({ source: "rollout", turnId: "prior" });
  const guidance = paste(true, "steer");
  await guidance("\r", write);
  const first = paste(false, "first");
  expect(pastedDigest).not.toHaveBeenCalled();
  await first("\r", write);
  await paste(false, "second")("\r", write);
  monitor.turnStarted({ source: "rollout", turnId: "first" });
  expect(monitor.awaitsSuccessor).toBe(true);
  monitor.turnStarted({ source: "hook", turnId: "second", prompt: "native echo" });
  expect(monitor.awaitsSuccessor).toBe(false);
  expect(pastedDigest.mock.calls).toEqual([["first"], ["second"]]);
  expect(submittedDigest).toHaveBeenCalledOnce();
});
