import { afterEach, expect, test, vi } from "vitest";
import { waitForInput } from "../../src/core/input/abort.ts";
import { recoverPaintedDraft } from "../../src/core/input/owned-draft-paint.ts";

afterEach(() => vi.useRealTimers());

test("working-draft cleanup stops waiting for an unacknowledged clear", async () => {
  vi.useFakeTimers();
  const signal = new AbortController().signal;
  const release = vi.fn((bounded: AbortSignal) => waitForInput(2_000, bounded));
  const recovery = recoverPaintedDraft(
    { stillVisible: () => true, cleared: () => false },
    signal,
    release,
  );
  await vi.advanceTimersByTimeAsync(1_000);
  await recovery;
  expect(release).toHaveBeenCalledOnce();
  expect(release.mock.calls[0]?.[0].aborted).toBe(true);
});
