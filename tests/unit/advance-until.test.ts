/** Fake-clock observation fails at its deadline instead of silently passing (PRD §12). */
import { afterEach, expect, test, vi } from "vitest";
import { advanceUntil } from "../helpers/advance-until.ts";

afterEach(() => vi.useRealTimers());

test("a missing event rejects exactly at its virtual deadline", async () => {
  vi.useFakeTimers({ now: 0 });
  const checks: number[] = [];
  const missing = () => {
    checks.push(Date.now());
    return false;
  };
  await expect(advanceUntil(missing, { stepMs: 5, timeoutMs: 12 })).rejects.toThrow(
    "Condition did not hold after 12 ms of virtual time",
  );
  expect(checks).toEqual([0, 5, 10, 12]);
});

test("a nonpositive step cannot stall the clock", async () => {
  await expect(advanceUntil(() => false, { stepMs: 0 })).rejects.toThrow(RangeError);
});
