/** Contain an unexpected recovery observer failure and keep the original timeout (PRD §5.7). */
import { expect, test, vi } from "vitest";
import type { PreparedPaste } from "../../src/core/input/paste-guard.ts";
import { settleQueuedDraft } from "../../src/runtime/session/queued-draft-recovery.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";

test("C-API-73 detached queue observation failures preserve the send error and report once", async () => {
  vi.useFakeTimers();
  const terminal = createHeadlessTerminal({ cols: 100, rows: 30 }, () => undefined);
  try {
    const signal = new AbortController().signal;
    const reportFailure = vi.fn();
    const finish = vi.fn();
    const draft = { cleared: () => false, paintedAfterSubmit: () => undefined };
    const prepared: PreparedPaste = {
      finishDraftTracking: finish,
      queue: {
        ...draft,
        submitted: true,
        callerInput: signal,
        stillVisible: () => false,
        submissionKey: () => "\t",
        matchesIdleDraft: () => false,
        watchNativePending: vi.fn(),
        observeCallerDraft: vi.fn(),
        matchesEditedPrompt: () => false,
        recovery: {
          key: () => undefined,
          revoked: () => false,
          retainedRevoked: () => false,
          retainedKey: () => {
            throw new Error("fixture observer failure");
          },
          setRetainedWakeup: vi.fn(),
        },
      },
      queuedRetry: { attempt: vi.fn(), attemptRetained: vi.fn(), reportFailure },
    };
    const wait = expect(
      settleQueuedDraft(terminal, draft, signal, signal, prepared),
    ).rejects.toMatchObject({
      code: "wait_timeout",
    });
    void wait.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(15_100);
    await wait;
    expect(reportFailure).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledOnce();
  } finally {
    await terminal.dispose();
    vi.useRealTimers();
  }
});
