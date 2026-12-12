/** Bound unknown startup input without charging rejected queue reservations (C-API-76). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { inputQueueLimits } from "../../src/core/control-queue/budget.ts";
import { ControlQueue } from "../../src/core/control-queue/index.ts";
import type { Cancel } from "../../src/core/control-queue/types.ts";
import { InputTargetTimeout } from "../../src/runtime/readiness/input-target-timeout.ts";

const report = vi.fn<() => void>();

beforeEach(() => {
  vi.useFakeTimers();
  report.mockReset();
});
afterEach(() => vi.useRealTimers());

function wait({ signal, error }: Cancel): Promise<void> {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(error()), { once: true });
  });
}

test("C-API-76 one unknown target warns once and expires every queued send", async () => {
  const hold = new InputTargetTimeout(report);
  const cancel = new AbortController();
  const pending = hold.watch(undefined, wait);
  const settled = vi.fn();
  void pending.then(settled, settled);
  const first = expect(pending).rejects.toMatchObject({ code: "wait_timeout" });
  const second = expect(
    hold.watch({ signal: cancel.signal, error: () => new Error("caller") }, wait),
  ).rejects.toMatchObject({ code: "wait_timeout" });
  hold.observe("screen");
  hold.observe("screen");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(report).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(479_999);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([first, second]);
});

test("C-API-76 recognized evidence stops a hold and preserves caller cancellation", async () => {
  const hold = new InputTargetTimeout(report);
  const cancel = new AbortController();
  const error = new Error("caller cancelled");
  hold.observe("screen");
  const result = expect(
    hold.watch({ signal: cancel.signal, error: () => error }, wait),
  ).rejects.toBe(error);
  await vi.advanceTimersByTimeAsync(119_999);
  hold.observe();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(report).not.toHaveBeenCalled();
  cancel.abort();
  await result;
  await hold.watch(undefined, () => Promise.resolve());
});

test("C-API-76 an indefinite screen hold still times out a subsequent draft hold", async () => {
  const hold = new InputTargetTimeout(report);
  hold.observe("screen");
  const expired = expect(
    hold.watch(undefined, wait, { inputTargetTimeout: "never" }),
  ).rejects.toMatchObject({
    code: "wait_timeout",
    message: "Queued input expired while waiting for Codex to repaint its draft or empty composer.",
  });
  await vi.advanceTimersByTimeAsync(660_000);
  expect(report).toHaveBeenCalledExactlyOnceWith("screen");
  hold.observe("draft");
  await vi.advanceTimersByTimeAsync(600_000);
  await expired;
  expect(report.mock.calls).toEqual([["screen"], ["draft"]]);
});

test("C-API-76 a rejected queue reservation never acquires target timers", async () => {
  const hold = new InputTargetTimeout(report);
  hold.observe("screen");
  const queue = new ControlQueue(
    () => Promise.resolve(),
    () => new Error("closed"),
    () => undefined,
  );
  const watch = vi.fn(hold.watch);
  queue.addInputTargetWatch();
  queue.addInputTargetWatch(watch);
  queue.addInputTargetWatch();
  await expect(queue.send("a".repeat(inputQueueLimits.bytes + 1), "message")).rejects.toMatchObject(
    {
      code: "input_queue_full",
    },
  );
  expect(watch).not.toHaveBeenCalled();
});
