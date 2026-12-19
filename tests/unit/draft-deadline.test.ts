/** Queue draft checks retain a deadline even without a cancellation signal. */
import { expect, test, vi } from "vitest";
import { waitForInput } from "../../src/core/input/abort.ts";
import { withDraftDeadline } from "../../src/core/input/draft-deadline.ts";

test("C-API-73 a native draft deadline works without caller cancellation", async () => {
  vi.useFakeTimers();
  try {
    const work = withDraftDeadline(undefined, 50, "no fresh draft", (signal) =>
      waitForInput(100, signal),
    );
    const rejected = expect(work).rejects.toMatchObject({
      code: "wait_timeout",
      message: "no fresh draft",
    });
    await vi.advanceTimersByTimeAsync(50);
    await rejected;
  } finally {
    vi.useRealTimers();
  }
});
