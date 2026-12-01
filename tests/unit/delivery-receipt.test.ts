/**
 * A send's delivery receipt publishes one outcome, only after the send resolves (C-API-73,
 * PRD §5.4).
 */
import { expect, onTestFinished, test, vi } from "vitest";
import { DeliveryReceipt, unconfirmed } from "../../src/core/delivery/receipt.ts";
import type { ElwoodDeliveryOutcome } from "../../src/core/delivery/types.ts";

import { assertStopInput, withStopInput } from "../../src/core/stop-input.ts";

const delivered = { outcome: "delivered", turnId: "turn-1" } as const;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function receipt(timeoutMs?: number) {
  const published: ElwoodDeliveryOutcome[] = [];
  return {
    published,
    receipt: new DeliveryReceipt((outcome) => published.push(outcome), timeoutMs),
  };
}

test("C-API-73 a send that was never tracked is untracked once it resolves", async () => {
  const { published, receipt: untracked } = receipt();
  untracked.publishAfter(Promise.resolve());
  await tick();
  expect(published).toEqual([unconfirmed("untracked")]);
});

test("C-API-73 an outcome settled before the send resolves waits for it, and the first wins", async () => {
  const { published, receipt: tracked } = receipt();
  tracked.track();
  tracked.settle(delivered);
  tracked.settle(unconfirmed("unattributed"));
  const sent = Promise.withResolvers<void>();
  tracked.publishAfter(sent.promise);
  await tick();
  expect(published).toEqual([]);
  sent.resolve();
  await sent.promise;
  // Published in a microtask, after the synchronous work that settled it.
  expect(published).toEqual([]);
  await tick();
  tracked.settle(unconfirmed("timeout"));
  await tick();
  expect(published).toEqual([delivered]);
});

/** The receipt's own timeout, on fake timers so the test controls when it fires. */
function fakeTimeout(): number {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return 1_000;
}

test("C-API-73 the default deadline is 15 seconds after send resolution", async () => {
  fakeTimeout();
  const timeoutMs = 15_000;
  const { published, receipt: tracked } = receipt();
  tracked.track();
  const send = Promise.withResolvers<void>();
  const followed = tracked.publishAfter(send.promise);
  await vi.advanceTimersByTimeAsync(timeoutMs);
  expect(published).toEqual([]);
  send.resolve();
  await followed;
  await vi.advanceTimersByTimeAsync(timeoutMs - 1);
  expect(published).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(published).toEqual([unconfirmed("timeout")]);
});

test("C-API-73 a send that rejects publishes nothing, even once settled", async () => {
  const timeoutMs = fakeTimeout();
  const { published, receipt: rejected } = receipt(timeoutMs);
  rejected.track();
  const send = Promise.withResolvers<void>();
  const followed = rejected.publishAfter(send.promise);
  rejected.settle(delivered);
  const error = new Error("not written");
  send.reject(error);
  await expect(followed).rejects.toBe(error);
  rejected.settle(delivered);
  await vi.advanceTimersByTimeAsync(timeoutMs * 2);
  expect(published).toEqual([]);
});

test("C-API-73 a publisher that throws is contained", async () => {
  const calls: ElwoodDeliveryOutcome[] = [];
  const thrown = new DeliveryReceipt((outcome) => {
    calls.push(outcome);
    throw new Error("listener failed");
  });
  thrown.publishAfter(Promise.resolve());
  await tick();
  // It ran once, and its throw reached neither this test nor an unhandled-error report.
  expect(calls).toEqual([unconfirmed("untracked")]);
});

test("C-API-73 a receipt listener does not inherit the completed Stop's input context", async () => {
  const session = { elwoodSessionId: "session" };
  const submitted = vi.fn();
  const pending = Promise.withResolvers<void>();
  const receipt = new DeliveryReceipt(() => {
    assertStopInput(session);
    submitted();
  });
  await withStopInput({ hookName: "Stop", session }, () => {
    receipt.publishAfter(pending.promise);
    return Promise.resolve();
  });
  pending.resolve();
  await tick();
  expect(submitted).toHaveBeenCalledOnce();
});

test("C-API-73 a hook after the receipt deadline cannot beat its delayed timer", async () => {
  const timeoutMs = fakeTimeout();
  const { published, receipt: tracked } = receipt(timeoutMs);
  tracked.track();
  tracked.publishAfter(Promise.resolve());
  await vi.advanceTimersByTimeAsync(0);
  const now = vi.spyOn(performance, "now").mockReturnValue(performance.now() + timeoutMs + 1);
  try {
    tracked.settle(delivered);
    await Promise.resolve();
    expect(published).toEqual([unconfirmed("timeout")]);
  } finally {
    now.mockRestore();
  }
});

test("C-API-73 a forwarded paste with no Enter before the deadline is untracked", async () => {
  const timeoutMs = fakeTimeout();
  const { published, receipt: missingEnter } = receipt(timeoutMs);
  missingEnter.expectEnter();
  await missingEnter.publishAfter(Promise.resolve());
  await vi.advanceTimersByTimeAsync(timeoutMs - 1);
  expect(published).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(published).toEqual([unconfirmed("untracked")]);
});

test("C-API-73 a recovered draft retired before Enter is untracked immediately", async () => {
  const { published, receipt: abandoned } = receipt();
  abandoned.expectEnter();
  await abandoned.publishAfter(Promise.resolve());
  abandoned.retire();
  await tick();
  expect(published).toEqual([unconfirmed("untracked")]);
});

test("C-API-73 a late recovery Enter cannot beat the delayed receipt timer", async () => {
  const timeoutMs = fakeTimeout();
  const { published, receipt: late } = receipt(timeoutMs);
  late.expectEnter();
  await late.publishAfter(Promise.resolve());
  const now = vi.spyOn(performance, "now").mockReturnValue(performance.now() + timeoutMs + 1);
  try {
    late.track();
    late.settle(delivered);
    await Promise.resolve();
    expect(published).toEqual([unconfirmed("untracked")]);
  } finally {
    now.mockRestore();
  }
});

test("C-API-73 receipt delivery follows the caller's returned send promise", async () => {
  const { published, receipt: early } = receipt();
  early.track();
  early.settle(delivered);
  await early.publishAfter(Promise.resolve());
  expect(published).toEqual([]);
  await tick();
  expect(published).toEqual([delivered]);
});
