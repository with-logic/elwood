/** Let a deliberate override pass an ordinary message that has yet to start writing (C-API-80). */
import type { QueuedOperation, WaitForInputTarget } from "./types.ts";

export const uncheckedPromptPriority = new Error(
  "An unchecked prompt has priority over this target wait.",
);

/** The startup persona, ergonomic sends, and loops use the readiness-bound message kind. */
function canYield(operation: QueuedOperation): boolean {
  return operation.kind === "raw_message";
}

export class UncheckedPriority {
  private targetWait?: AbortController | undefined;
  private yielding = false;

  /** Preserve other queued controls while finding the first explicit prompt behind ordinary sends. */
  private candidate(queue: readonly QueuedOperation[]): number {
    const index = queue.findIndex((operation) => !canYield(operation));
    return index >= 0 && queue[index]?.kind === "unchecked_prompt" ? index : -1;
  }

  interruptTarget(queue: readonly QueuedOperation[]): void {
    if (!this.targetWait || this.targetWait.signal.aborted) return;
    const index = this.candidate(queue);
    if (index < 0) return;
    this.yielding = true;
    this.targetWait.abort(uncheckedPromptPriority);
  }

  select(queue: readonly QueuedOperation[], composerWait?: QueuedOperation): number {
    const interruptedTargetWait = this.yielding;
    const rawMessageWaitingForClearance = composerWait && canYield(composerWait);
    this.yielding = false;
    return interruptedTargetWait || rawMessageWaitingForClearance ? this.candidate(queue) : -1;
  }

  restoreIndex(queue: readonly QueuedOperation[], skipped: readonly QueuedOperation[]): number {
    // A readiness bypass skipped older operations. Restore behind any that still wait.
    return skipped.reduce((next, prior) => Math.max(next, queue.indexOf(prior) + 1), 0);
  }

  /** Park only the pre-write wait. A submitted paste, attachment, or control is never interrupted. */
  watch(operation: QueuedOperation, wait: WaitForInputTarget): WaitForInputTarget {
    if (!canYield(operation)) return wait;
    return (signal, policy) => {
      const abort = new AbortController();
      const waiting = wait(AbortSignal.any([signal, abort.signal]), policy);
      if (!waiting) return undefined;
      this.targetWait = abort;
      return waiting
        .then(() => abort.signal.throwIfAborted())
        .finally(() => {
          this.targetWait = undefined;
        });
    };
  }
}
