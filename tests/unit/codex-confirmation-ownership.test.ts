/** Prompt confirmation and physical ownership share one acceptance digest (C-API-31, C-API-77). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CodexInputConfirmation } from "../../src/codex/session/input-confirmation.ts";
import { CodexSubmissionOrder } from "../../src/codex/session/submission-order.ts";
import type { PasteDispatch } from "../../src/core/input/paste-guard.ts";
import { digestPrompt } from "../../src/core/input/prompt-digest.ts";
import {
  createAcceptanceSignal,
  registerAcceptanceSignal,
} from "../../src/core/simple/acceptance-signal.ts";
import type { SessionWarningSink } from "../../src/core/warnings/session.ts";
import { setBackstopInputDroppedForTests } from "../../src/runtime/session/backstop-input-seam.ts";
import { watched } from "./backstop-input-harness.ts";

const forward: PasteDispatch = (_data, write) => write();
const enter = () =>
  vi.fn(async (_digest: string, _guidance: boolean, write: () => void | Promise<void>) => {
    await write();
  });
function setup() {
  const session = {
    elwoodSessionId: "s",
    closing: new AbortController(),
    emitWarnings: vi.fn<SessionWarningSink["emitWarnings"]>(),
  };
  const pastedDigest = vi.fn((text: string) => digestPrompt(text));
  const submittedDigest = vi.fn(({ prompt }: { prompt: string }) => digestPrompt(prompt));
  registerAcceptanceSignal(
    session,
    createAcceptanceSignal((text) => text, undefined, { pastedDigest, submittedDigest }),
  );
  const order = {
    enter: enter(),
    hasUntrackedPredecessor: false,
    claimReusedTurnId: () => false,
    observeSubmit: vi.fn((turnId: string, readDigest: () => string) => {
      readDigest();
      return turnId !== "late";
    }),
  };
  const monitor = new CodexInputConfirmation(session, order);
  return { monitor, order, session, pastedDigest, submittedDigest };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  setBackstopInputDroppedForTests(false);
  vi.useRealTimers();
});

test("C-API-31 only a successful first Enter can own delivery, including idle guidance", async () => {
  const { monitor, order, pastedDigest, session } = setup();
  const prepared = { normalizedPromptDigest: digestPrompt("same") };
  const guidance = monitor.observePaste(forward, " same ", true, prepared);
  const write = vi.fn<() => void>();
  await guidance("paste", write);
  await guidance("\r", () => {
    expect(order.enter).toHaveBeenCalledExactlyOnceWith(
      prepared.normalizedPromptDigest,
      true,
      expect.any(Function),
      prepared,
    );
    monitor.observeSubmit({ turnId: "owned", prompt: "same" });
  });
  await guidance("\r", write);
  await monitor.observePaste(forward, "steer", true)("\r", write);
  session.closing.abort();
  await monitor.observePaste(forward, "closed", false)("\r", write);
  expect(order.enter).toHaveBeenCalledOnce();
  expect(pastedDigest).not.toHaveBeenCalled();
  vi.advanceTimersByTime(5_000);
  expect(session.emitWarnings).not.toHaveBeenCalled();
});

test("C-API-31 a late predecessor echo confirms its Enter without replacing the successor", async () => {
  const { monitor, session, submittedDigest } = setup();
  await monitor.observePaste(forward, "first", false)("\r", () => {});
  await monitor.observePaste(forward, "second", false)("\r", () => {});
  expect(monitor.observeSubmit({ turnId: "current", prompt: "second" })).toBe(true);
  const retry = monitor.captureRecovery({ revoked: () => false }, false);
  expect(monitor.observeSubmit({ turnId: "late", prompt: "first" })).toBe(false);
  monitor.observeVerifiedRootStart("current");
  expect(retry.revoked()).toBe(false);
  expect(submittedDigest).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(5_000);
  expect(session.emitWarnings).not.toHaveBeenCalled();
});

test("C-API-77 an actual backstop Enter shares its digest and owns only the thirty-second deadline", async () => {
  const owner = { enter: enter() };
  const { guard, emitWarnings } = watched({}, true, undefined, owner);
  const write = vi.fn<() => void>();
  const digest = digestPrompt("prepared");
  const prepared = { normalizedPromptDigest: digest };
  const observe = guard.observePaste!("raw", undefined, true, prepared)!;
  await observe("paste", write);
  await observe("\r", write);
  await observe("\r", write);
  expect(write).toHaveBeenCalledTimes(3);
  expect(owner.enter).toHaveBeenCalledExactlyOnceWith(digest, true, expect.any(Function), prepared);
  vi.advanceTimersByTime(5_000);
  expect(emitWarnings).not.toHaveBeenCalled();
  vi.advanceTimersByTime(25_000);
  expect(emitWarnings.mock.calls[0]?.[0][0]?.code).toBe("backstop_input_unconfirmed");
});

test("C-API-77 a dropped backstop Enter cannot claim ownership", async () => {
  const owner = { enter: enter() };
  const { send, dispatch, emitWarnings } = watched({}, true, undefined, owner);
  setBackstopInputDroppedForTests(true);
  await send();
  expect(dispatch).not.toHaveBeenCalled();
  expect(owner.enter).not.toHaveBeenCalled();
  vi.advanceTimersByTime(30_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("C-API-31 rejecting the physical write rolls back the provisional successor and its deadline", async () => {
  const { session } = setup();
  const order = new CodexSubmissionOrder();
  const monitor = new CodexInputConfirmation(session, order);
  order.observeWorking();
  monitor.observeWorking();
  const write = monitor.observePaste(forward, "second", false);
  await expect(
    write("\r", () => {
      expect(order.awaitsSuccessor).toBe(true);
      return Promise.reject(new Error("write failed"));
    }),
  ).rejects.toThrow("write failed");
  expect(order.awaitsSuccessor).toBe(false);
  vi.advanceTimersByTime(5_000);
  expect(session.emitWarnings).not.toHaveBeenCalled();
});

test("C-API-31 replaying a rejected predecessor's echo cannot confirm a second identical Enter", async () => {
  const { monitor, session } = setup();
  await monitor.observePaste(forward, "repeat", false)("\r", () => {});
  await monitor.observePaste(forward, "repeat", false)("\r", () => {});
  expect(monitor.observeSubmit({ turnId: "late", prompt: "repeat" })).toBe(false);
  expect(monitor.observeSubmit({ turnId: "late", prompt: "repeat" })).toBe(false);
  vi.advanceTimersByTime(5_000);
  expect(session.emitWarnings).toHaveBeenCalledOnce();
});

function correlated() {
  const { session } = setup();
  const order = new CodexSubmissionOrder();
  const monitor = new CodexInputConfirmation(session, order);
  const paste = (text: string, dispatch = () => {}) =>
    monitor.observePaste(forward, text, false)("\r", dispatch);
  const working = () => {
    order.observeWorking();
    monitor.observeWorking();
  };
  return { order, monitor, paste, working, warnings: session.emitWarnings };
}

test("C-API-31 a failed Enter restores the preceding timer's protection from an ambiguous echo", async () => {
  const { monitor, paste, working, warnings } = correlated();
  await paste("same");
  working();
  await paste("same");
  await expect(
    paste("failed", () => {
      throw new Error("write failed");
    }),
  ).rejects.toThrow("write failed");
  expect(monitor.observeSubmit({ turnId: "A", prompt: "same" })).toBe(false);
  vi.advanceTimersByTime(5_000);
  expect(warnings).toHaveBeenCalledOnce();
});

test("C-API-31 an untracked predecessor's late echo cannot acknowledge an intermediate physical Enter", async () => {
  const { monitor, paste, working, warnings } = correlated();
  working();
  await paste("shared");
  await paste("successor");
  expect(monitor.observeSubmit({ turnId: "raw", prompt: "shared" })).toBe(false);
  vi.advanceTimersByTime(5_000);
  expect(warnings).toHaveBeenCalledTimes(2);
});

test("C-API-31 a verified successor with identical text clears its own later deadline", async () => {
  const { order, monitor, paste, warnings } = correlated();
  await paste("same");
  vi.advanceTimersByTime(1_000);
  await paste("same");
  for (const id of ["A", "B"]) {
    order.observeVerifiedStart(id);
    monitor.observeVerifiedRootStart(id);
  }
  expect(monitor.observeSubmit({ turnId: "B", prompt: "same" })).toBe(true);
  vi.advanceTimersByTime(4_000);
  expect(warnings).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1_000);
  expect(warnings).toHaveBeenCalledOnce();
});
