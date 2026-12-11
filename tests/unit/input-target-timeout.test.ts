import { afterEach, beforeEach, expect, test, vi } from "vitest";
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
  const first = expect(hold.watch(undefined, wait)).rejects.toMatchObject({ code: "wait_timeout" });
  const second = expect(
    hold.watch({ signal: cancel.signal, error: () => new Error("caller") }, wait),
  ).rejects.toMatchObject({ code: "wait_timeout" });
  hold.observe(true);
  hold.observe(true);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(report).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(480_000);
  await Promise.all([first, second]);
});

test("C-API-76 recognized evidence stops a hold and preserves caller cancellation", async () => {
  const hold = new InputTargetTimeout(report);
  const cancel = new AbortController();
  const error = new Error("caller cancelled");
  hold.observe(true);
  const result = expect(
    hold.watch({ signal: cancel.signal, error: () => error }, wait),
  ).rejects.toBe(error);
  await vi.advanceTimersByTimeAsync(119_999);
  hold.observe(false);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(report).not.toHaveBeenCalled();
  cancel.abort();
  await result;
  await hold.watch(undefined, () => Promise.resolve());
});
