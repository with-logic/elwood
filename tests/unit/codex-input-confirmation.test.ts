/** Only live Codex turn boundaries confirm submitted input (PRD §5.3, §5.7). */
import { afterEach, expect, test, vi } from "vitest";
import { registerCodexTurnReaders } from "../../src/codex/accepted-turn.ts";
import { CodexInputConfirmation } from "../../src/codex/session/input-confirmation.ts";
import {
  createAcceptanceSignal,
  registerAcceptanceSignal,
} from "../../src/core/simple/acceptance-signal.ts";
import type { SessionWarningSink } from "../../src/core/warnings/session.ts";

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers();
  const closing = new AbortController();
  const emitWarnings = vi.fn<SessionWarningSink["emitWarnings"]>();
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

test("later native work cancels the deadline and guidance during a confirmed turn needs no new start", async () => {
  const { emitWarnings, monitor, paste, write } = setup();
  const first = paste();
  await first("\r", write);
  monitor.observeWorking();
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
  monitor.observeWorking(); // Guidance may steer this confirmed turn.
  await paste(true)("\r", write);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
});

test("failed writes, boundaries during Enter, and shutdown leave no deadline", async () => {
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

test("a physical Enter has its own deadline across duplicate hook, render and rollout evidence", async () => {
  const { emitWarnings, monitor, paste, write } = setup();
  await paste()("\r", write);
  await paste()("\r", write);
  monitor.observeWorking();
  monitor.observeSubmit("old", "default");
  monitor.observeVerifiedStart("old");
  await paste()("\r", write);
  monitor.observeVerifiedStart("new");
  monitor.observeSubmit("new", "default");
  monitor.observeWorking();
  monitor.turnEnded();
  monitor.turnEnded();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
});

test("an authenticated prompt echo confirms the matching physical Enter", async () => {
  const { emitWarnings, monitor, paste, write } = setup();
  await paste(false, "lost")("\r", write);
  await vi.advanceTimersByTimeAsync(1_000);
  await paste(false, " delivered ")("\r", write);
  monitor.observeSubmit("external", "elsewhere");
  monitor.observeSubmit("second", "delivered");
  await vi.advanceTimersByTimeAsync(4_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
});

test("only a successful physical Enter supersedes an active rollout turn", async () => {
  const { monitor, paste, write } = setup();
  monitor.observeVerifiedStart("prior");
  await paste(true)("\r", write);
  expect(monitor.awaitsSuccessor).toBe(false);
  await expect(paste()("\r", () => Promise.reject(new Error("write")))).rejects.toThrow("write");
  expect(monitor.awaitsSuccessor).toBe(false);
  await paste(false, "next")("\r", write);
  monitor.turnEnded();
  await vi.advanceTimersByTimeAsync(5_000);
  monitor.observeSubmit("external", "other");
  expect(monitor.awaitsSuccessor).toBe(true);
  monitor.observeSubmit("next", "next");
  expect(monitor.awaitsSuccessor).toBe(false);
});

test("the registered acceptance signal hashes only tracked physical pastes", async () => {
  const { session, monitor, paste, write } = setup();
  const pastedDigest = vi.fn((payload: string) => payload);
  const submittedDigest = vi.fn(() => "second");
  registerAcceptanceSignal(
    session,
    createAcceptanceSignal((text) => text, undefined, { pastedDigest, submittedDigest }),
  );
  monitor.observeVerifiedStart("prior");
  const guidance = paste(true, "steer");
  await guidance("\r", write);
  const first = paste(false, "first");
  expect(pastedDigest).not.toHaveBeenCalled();
  await first("\r", write);
  await paste(false, "second")("\r", write);
  monitor.observeVerifiedStart("first");
  expect(monitor.awaitsSuccessor).toBe(true);
  monitor.observeSubmit("second", "native echo");
  expect(monitor.awaitsSuccessor).toBe(false);
  expect(pastedDigest.mock.calls).toEqual([["first"], ["second"]]);
  expect(submittedDigest).toHaveBeenCalledOnce();
});

test.each([
  {
    order: "submit echo first",
    observe(monitor: CodexInputConfirmation) {
      monitor.observeSubmit("B", "next");
      monitor.observeVerifiedStart("B");
    },
  },
  {
    order: "verified start first",
    observe(monitor: CodexInputConfirmation) {
      monitor.observeVerifiedStart("B");
      monitor.observeSubmit("B", "next");
    },
  },
])("a matching echo confirms a screen-only turn's successor ($order)", async ({ observe }) => {
  const { monitor, paste, write, emitWarnings } = setup();
  monitor.observeWorking();
  await paste(false, "next")("\r", write);
  observe(monitor);
  expect(monitor.awaitsSuccessor).toBe(false);
  monitor.turnEnded();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).not.toHaveBeenCalled();
});

test("a distinct native start revokes an ordinary successor's retry", () => {
  const { monitor } = setup();
  monitor.observeVerifiedStart("A");
  const recovery = monitor.captureRecovery({ revoked: () => false }, false);
  monitor.observeVerifiedStart("B");
  expect(recovery.revoked()).toBe(true);
});

test("a repeated submit hook cannot acknowledge an additional Enter", async () => {
  const { monitor, paste, write, emitWarnings } = setup();
  monitor.observeSubmit("A", "same");
  await paste(false, "same")("\r", write);
  monitor.observeSubmit("A", "same");
  expect(monitor.awaitsSuccessor).toBe(true);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("a working frame followed by a submit echo confirms the delivered successor among two Enters", async () => {
  const { monitor, paste, write, emitWarnings } = setup();
  monitor.observeSubmit("A", "first");
  await paste(false, "missed")("\r", write);
  await paste(false, "delivered")("\r", write);
  monitor.turnEnded();
  monitor.observeWorking();
  monitor.observeSubmit("C", "delivered");
  expect(monitor.awaitsSuccessor).toBe(false);
  monitor.turnEnded();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
});
