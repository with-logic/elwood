/** Codex prompt delivery confirmation and recovery at physical Enter (C-API-31). */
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
  };
  registerCodexTurnReaders(session);
  const monitor = new CodexInputConfirmation(session);
  const paste = (guidance = false, payload = "default") =>
    monitor.observePaste((_data, write) => write(), payload, guidance);
  const write = vi.fn<() => void>();
  return { closing, emitWarnings, session, monitor, paste, write };
}

test("C-API-31 later native work cancels the deadline and guidance during a confirmed turn needs no new start", async () => {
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

test("C-API-31 failed writes, boundaries during Enter, and shutdown leave no deadline", async () => {
  const { closing, emitWarnings, monitor, paste, write } = setup();
  await expect(paste()("\r", () => Promise.reject(new Error("write")))).rejects.toThrow("write");
  const dispatch = Promise.withResolvers<void>();
  const pending = paste()("\r", () => dispatch.promise);
  monitor.observeVerifiedRootStart("accepted-during-Enter");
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

test("C-API-31 a physical Enter has its own deadline across duplicate hook, render and rollout evidence", async () => {
  const { emitWarnings, monitor, paste, write } = setup();
  await paste()("\r", write);
  await paste()("\r", write);
  monitor.observeWorking();
  monitor.observeSubmit({ turnId: "old", prompt: "default" });
  monitor.observeVerifiedRootStart("old");
  await paste()("\r", write);
  monitor.observeVerifiedRootStart("new");
  monitor.observeSubmit({ turnId: "new", prompt: "default" });
  monitor.observeWorking();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
});

test("C-API-31 an authenticated prompt echo confirms the matching physical Enter", async () => {
  const { emitWarnings, monitor, paste, write } = setup();
  await paste(false, "lost")("\r", write);
  await vi.advanceTimersByTimeAsync(1_000);
  await paste(false, " delivered ")("\r", write);
  monitor.observeSubmit({ turnId: "external", prompt: "elsewhere" });
  monitor.observeSubmit({ turnId: "second", prompt: "delivered" });
  await vi.advanceTimersByTimeAsync(4_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
});

test("C-API-31 the registered acceptance signal hashes only tracked physical pastes", async () => {
  const { session, monitor, paste, write } = setup();
  const pastedDigest = vi.fn((payload: string) => payload);
  const submittedDigest = vi.fn(() => "second");
  registerAcceptanceSignal(
    session,
    createAcceptanceSignal((text) => text, undefined, { pastedDigest, submittedDigest }),
  );
  monitor.observeVerifiedRootStart("prior");
  const guidance = paste(true, "steer");
  await guidance("\r", write);
  const first = paste(false, "first");
  expect(pastedDigest).not.toHaveBeenCalled();
  await first("\r", write);
  await paste(false, "second")("\r", write);
  monitor.observeVerifiedRootStart("first");
  monitor.observeSubmit({ turnId: "second", prompt: "native echo" });
  expect(pastedDigest.mock.calls).toEqual([["first"], ["second"]]);
  expect(submittedDigest).toHaveBeenCalledOnce();
});

test.each([
  {
    order: "submit echo first",
    observe(monitor: CodexInputConfirmation) {
      monitor.observeSubmit({ turnId: "B", prompt: "next" });
      monitor.observeVerifiedRootStart("B");
    },
  },
  {
    order: "verified start first",
    observe(monitor: CodexInputConfirmation) {
      monitor.observeVerifiedRootStart("B");
      monitor.observeSubmit({ turnId: "B", prompt: "next" });
    },
  },
])("C-API-31 a matching echo confirms a screen-only turn's successor ($order)", async ({
  observe,
}) => {
  const { monitor, paste, write, emitWarnings } = setup();
  monitor.observeWorking();
  await paste(false, "next")("\r", write);
  observe(monitor);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).not.toHaveBeenCalled();
});

test("C-API-31 a distinct native start revokes an ordinary successor's retry", () => {
  const { monitor } = setup();
  monitor.observeVerifiedRootStart("A");
  const recovery = monitor.captureRecovery({ revoked: () => false }, "pasted_input");
  monitor.observeVerifiedRootStart("B");
  expect(recovery.revoked()).toBe(true);
});

test("C-API-31 a repeated submit hook cannot acknowledge an additional Enter", async () => {
  const { monitor, paste, write, emitWarnings } = setup();
  monitor.observeSubmit({ turnId: "A", prompt: "same" });
  await paste(false, "same")("\r", write);
  monitor.observeSubmit({ turnId: "A", prompt: "same" });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("C-API-31 a working frame followed by a submit echo confirms the delivered successor among two Enters", async () => {
  const { monitor, paste, write, emitWarnings } = setup();
  monitor.observeSubmit({ turnId: "A", prompt: "first" });
  await paste(false, "missed")("\r", write);
  await paste(false, "delivered")("\r", write);
  monitor.turnEnded();
  monitor.observeWorking();
  monitor.observeSubmit({ turnId: "C", prompt: "delivered" });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledTimes(1);
});

test("C-API-31 an end without a start confirms a lone idle Enter, while duplicate ends cannot confirm a successor", async () => {
  const { monitor, paste, write, emitWarnings } = setup();
  const recovery = monitor.captureRecovery({ revoked: () => false }, "unchecked_prompt");
  await paste(false, "idle Enter")("\r", write);
  monitor.turnEnded();
  expect(recovery.revoked()).toBe(true);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).not.toHaveBeenCalled();

  monitor.observeWorking();
  await paste(false, "successor")("\r", write);
  monitor.turnEnded();
  monitor.turnEnded();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("C-API-31 an ended rollout's first submit cannot confirm a later Enter", async () => {
  const { monitor, paste, write, emitWarnings } = setup();
  monitor.observeVerifiedRootStart("earlier");
  monitor.turnEnded();
  await paste()("\r", write);
  monitor.observeSubmit({ turnId: "earlier", prompt: "default" });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});
