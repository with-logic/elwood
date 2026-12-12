/** Let a deliberate override pass an ordinary message that has yet to start writing (C-API-80). */
import type { ControlAdmissions } from "./admission.ts";
import type { QueuedOperation, WaitForInputTarget } from "./types.ts";

export const uncheckedPromptPriority = new Error(
  "An unchecked prompt has priority over this target wait.",
);

function canYield(operation: QueuedOperation): boolean {
  return (
    (operation.kind === "raw_message" || operation.kind === "message") &&
    operation.origin.kind === "caller" &&
    !operation.origin.awaitInputConsumption
  );
}

export class UncheckedPriority {
  private targetWait?: AbortController | undefined;
  private preferred?: QueuedOperation | undefined;

  /** Preserve other queued controls while finding the first explicit prompt behind ordinary sends. */
  private candidate(queue: readonly QueuedOperation[]): number {
    const index = queue.findIndex((operation) => !canYield(operation));
    return index >= 0 && queue[index]?.kind === "unchecked_prompt" ? index : -1;
  }

  interruptTarget(queue: readonly QueuedOperation[]): void {
    if (!this.targetWait || this.targetWait.signal.aborted) return;
    const index = this.candidate(queue);
    if (index < 0) return;
    this.preferred = queue[index];
    this.targetWait.abort(uncheckedPromptPriority);
  }

  select(queue: readonly QueuedOperation[], admissions: ControlAdmissions): number {
    const preferred = this.preferred;
    this.preferred = undefined;
    const index = preferred ? queue.indexOf(preferred) : -1;
    if (index >= 0) return index;
    const composerWait = admissions.waitingForComposer;
    const next = composerWait && canYield(composerWait) ? this.candidate(queue) : -1;
    if (next >= 0) admissions.interruptComposerWait(uncheckedPromptPriority);
    return next;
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
