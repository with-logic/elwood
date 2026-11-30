/**
 * A send's delivery receipt publishes one outcome, only after the send resolves (C-API-73,
 * PRD §5.4).
 */
import { expect, onTestFinished, test, vi } from "vitest";
import { DeliveryReceipt, unconfirmed } from "../../src/core/delivery/receipt.ts";
import type { ElwoodDeliveryOutcome } from "../../src/core/delivery/types.ts";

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

test("C-API-73 a tracked send that no hook settles times out", async () => {
  const timeoutMs = fakeTimeout();
  const { published, receipt: tracked } = receipt(timeoutMs);
  tracked.track();
  tracked.publishAfter(Promise.resolve());
  await vi.advanceTimersByTimeAsync(timeoutMs - 1);
  expect(published).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(published).toEqual([unconfirmed("timeout")]);
});

test("C-API-73 a send that rejects publishes nothing, even once settled", async () => {
  const timeoutMs = fakeTimeout();
  const { published, receipt: rejected } = receipt(timeoutMs);
  rejected.track();
  const sent = Promise.reject(new Error("not written"));
  rejected.publishAfter(sent);
  await expect(sent).rejects.toThrow("not written");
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
