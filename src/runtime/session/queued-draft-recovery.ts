/** Native clearance and retained recovery for a physical Codex Tab. */
import { ElwoodError } from "../../core/errors.ts";
import { submittedComposer } from "../../core/input/composer-cleanup.ts";
import type { PreparedPaste } from "../../core/input/paste-guard.ts";
import { RenderWakeup } from "../../core/input/render-wakeup.ts";
import { subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { waitForDraftRelease } from "./previous-draft-write-guard.ts";

const queuedDraftRecoveryDelayMs = 5_000;

function waitForQueuedDraftRelease(
  terminal: ElwoodTerminal,
  draft: { cleared: () => boolean; paintedAfterSubmit: () => number | undefined },
  signal: AbortSignal,
  prepared: PreparedPaste | undefined,
): Promise<void> {
  const retry = prepared?.attemptQueuedRecovery;
  return waitForDraftRelease(
    terminal,
    draft.cleared,
    signal,
    retry && {
      attemptRecovery: (waiting) => retry(waiting, () => draft.paintedAfterSubmit() !== undefined),
      recoveryDelayMs: queuedDraftRecoveryDelayMs,
      waitForWakeup: () => prepared.queuedDraftOwnerEnded,
    },
  );
}

/** The caller's deadline does not discard the only proof of a submitted Tab draft. */
function retainQueuedDraft(
  terminal: ElwoodTerminal,
  draft: { cleared: () => boolean; paintedAfterSubmit: () => number | undefined },
  closing: AbortSignal,
  prepared: PreparedPaste,
): void {
  const queue = prepared.queue!;
  queue.retainedAfterTimeout = true;
  const { recovery, callerInput } = queue;
  const attempt = prepared.attemptRetainedQueueEnter;
  if (!(recovery && callerInput && attempt)) return;
  const finish = prepared.finishQueuedDraft;
  prepared.finishQueuedDraft = undefined;
  const signal = AbortSignal.any([closing, callerInput]);
  const held = () => !(signal.aborted || recovery.retainedRevoked() || draft.cleared());
  const frames = new RenderWakeup((wake) => {
    recovery.retain(wake);
    return subscribeRender(terminal, wake);
  });
  const watch = async () => {
    try {
      while (held()) {
        frames.consume();
        if (recovery.retainedKey())
          await attempt(signal, () => held() && draft.paintedAfterSubmit() !== undefined);
        if (held()) await frames.wait(signal);
      }
    } finally {
      frames.dispose();
      finish?.();
    }
  };
  void watch().catch(() => undefined);
}

export async function settleQueuedDraft(
  terminal: ElwoodTerminal,
  draft: { cleared: () => boolean; paintedAfterSubmit: () => number | undefined },
  signal: AbortSignal,
  closing: AbortSignal,
  prepared: PreparedPaste,
): Promise<void> {
  try {
    await waitForQueuedDraftRelease(terminal, draft, signal, prepared);
  } catch (error) {
    if (
      !signal.aborted &&
      prepared.queue?.submitted &&
      error instanceof ElwoodError &&
      error.code === "wait_timeout"
    )
      retainQueuedDraft(terminal, draft, closing, prepared);
    throw error;
  }
  submittedComposer(terminal);
}
