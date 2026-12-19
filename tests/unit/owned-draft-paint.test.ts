import { afterEach, expect, test, vi } from "vitest";
import { waitForInput } from "../../src/core/input/abort.ts";
import { recoverPaintedDraft, waitForDraftPaint } from "../../src/core/input/owned-draft-paint.ts";

afterEach(() => vi.useRealTimers());

test("without working paint proof cleanup keeps its caller's signal", async () => {
  const signal = new AbortController().signal;
  const release = vi.fn().mockResolvedValue(undefined);
  await recoverPaintedDraft(undefined, signal, release);
  expect(release).toHaveBeenCalledExactlyOnceWith(signal);
});

test("the successor waits for a fresh empty frame after owned cleanup has finished", async () => {
  vi.useFakeTimers();
  const signal = new AbortController().signal;
  const cleared = vi.fn(() => false);
  const flush = vi.fn().mockResolvedValue(undefined);
  const admitted = vi.fn();
  const ready = waitForDraftPaint({ cleared, stillVisible: () => false }, signal, flush).then(
    admitted,
  );
  await vi.advanceTimersByTimeAsync(1);
  expect(flush).toHaveBeenCalledOnce();
  expect(cleared).toHaveBeenCalled();
  expect(admitted).not.toHaveBeenCalled();
  cleared.mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(200);
  await ready;
  expect(admitted).toHaveBeenCalledOnce();
});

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
