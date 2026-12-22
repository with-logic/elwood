/** Native clearance and retained recovery for a physical Codex Tab (PRD §5.7). */
import { ElwoodError } from "../../core/errors.ts";
import { submittedComposer } from "../../core/input/composer-cleanup.ts";
import { composerClearKeys } from "../../core/input/constants.ts";
import type { NativePromptQueue, PreparedPaste } from "../../core/input/paste-guard.ts";
import { RenderWakeup } from "../../core/input/render-wakeup.ts";
import { captureNativePaintGeneration, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { waitForDraftRelease } from "./previous-draft-write-guard.ts";

const queuedDraftRecoveryDelayMs = 5_000;

function waitForQueuedDraftRelease(
  terminal: ElwoodTerminal,
  draft: { cleared: () => boolean; paintedAfterSubmit: () => number | undefined },
  signal: AbortSignal,
  prepared: PreparedPaste,
): Promise<void> {
  const retry = prepared.queuedRetry;
  return waitForDraftRelease(
    terminal,
    draft.cleared,
    signal,
    retry && {
      attemptRecovery: (waiting) =>
        retry.attempt(waiting, () => draft.paintedAfterSubmit() !== undefined),
      recoveryDelayMs: queuedDraftRecoveryDelayMs,
      includeDraftClearanceHelp: () => prepared.queue?.recovery !== undefined,
      waitForWakeup: () => prepared.queuedDraftOwnerEnded,
    },
  );
}

/** A deliberate caller clear retires the pending intent only after native acknowledgment. */
export function watchCallerDiscard(
  terminal: ElwoodTerminal,
  queue: NativePromptQueue,
  held: () => boolean,
): void {
  const cleared = queue.cleared;
  let callerDiscarded: (() => boolean) | undefined;
  queue.noteCallerDiscard = (input, owner) => {
    if (input !== composerClearKeys && input !== "\u0015") return;
    if (!(held() && (queue.matchesIdleDraft() || queue.stillVisible()))) return;
    const fresh = captureNativePaintGeneration(terminal);
    callerDiscarded = () => !owner.aborted && fresh() !== undefined;
  };
  queue.cleared = () => {
    if (!cleared()) return false;
    if (callerDiscarded?.()) {
      callerDiscarded = undefined;
      queue.onErased?.();
    }
    return true;
  };
}

/** The caller's deadline does not discard the only proof of a submitted Tab draft. */
function retainQueuedDraft(
  terminal: ElwoodTerminal,
  draft: { cleared: () => boolean; paintedAfterSubmit: () => number | undefined },
  closing: AbortSignal,
  prepared: PreparedPaste,
  queue: NativePromptQueue,
): void {
  const { recovery, callerInput } = queue;
  const retry = prepared.queuedRetry;
  if (!(recovery && callerInput && retry)) return;
  queue.retainedAfterTimeout = true;
  if (queue.recoveryEnterAttempted) return;
  const finish = prepared.finishDraftTracking;
  prepared.finishDraftTracking = undefined;
  const signal = AbortSignal.any([closing, callerInput]);
  const held = () => !(signal.aborted || recovery.retainedRevoked() || draft.cleared());
  watchCallerDiscard(terminal, queue, held);
  const frames = new RenderWakeup((wake) => {
    recovery.setRetainedWakeup(wake);
    return subscribeRender(terminal, wake);
  });
  const watch = async () => {
    try {
      while (held() && !queue.recoveryEnterAttempted) {
        frames.consume();
        if (recovery.retainedKey())
          await retry.attemptRetained(
            signal,
            () => held() && draft.paintedAfterSubmit() !== undefined,
          );
        if (held() && !queue.recoveryEnterAttempted) await frames.wait(signal);
      }
    } finally {
      frames.dispose();
      finish?.();
    }
  };
  void watch().catch(() => {
    if (!signal.aborted) retry.reportFailure();
  });
}

/**
 * Preserve the operation's timeout even when an owned draft can still recover.
 * After a submitted Tab times out, the watcher takes the paste finalizer from
 * the caller. Session close, raw caller input, native clearance, or revoked
 * ownership ends that watch independently of the original operation's deadline.
 */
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
    const queue = prepared.queue;
    if (
      !signal.aborted &&
      queue?.submitted &&
      error instanceof ElwoodError &&
      error.code === "wait_timeout"
    )
      retainQueuedDraft(terminal, draft, closing, prepared, queue);
    throw error;
  }
  submittedComposer(terminal);
}
