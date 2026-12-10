/**
 * `waitFor`, the real-CLI e2e tests' poll (PRD §12): a reading of `false` or `undefined` keeps it
 * polling, and any other value, `null` included, ends it.
 */
import { afterEach, beforeEach, expect, expectTypeOf, test, vi } from "vitest";
import { waitFor } from "../e2e/wait-for.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("a reading that returns false keeps the wait going until it holds", async () => {
  let reads = 0;
  const waiting = waitFor(() => ++reads >= 3, "the condition", 5_000);
  await vi.advanceTimersByTimeAsync(500);
  await expect(waiting).resolves.toBe(true);
  // It never resolves with `false`, and its type says so, even when `T` is spelled `boolean`.
  expectTypeOf(waitFor<boolean>).returns.resolves.toEqualTypeOf<true>();
});

test("undefined keeps the wait going, and the value that ends it is returned", async () => {
  let reads = 0;
  const waiting = waitFor(() => (++reads >= 2 ? "found" : undefined), "the row", 5_000);
  await vi.advanceTimersByTimeAsync(250);
  await expect(waiting).resolves.toBe("found");
});

test("null is a value: it ends the wait at once", async () => {
  await expect(waitFor(() => null, "the match", 5_000)).resolves.toBeNull();
});

test("a reading that never holds times out under its label", async () => {
  const waiting = waitFor(() => false, "the banner", 1_000);
  const failed = expect(waiting).rejects.toThrow("Timed out waiting for the banner");
  await vi.advanceTimersByTimeAsync(1_250);
  await failed;
});
