/** Queue lifecycle and cancellation bookkeeping (PRD §5.3/§5.9). */
import { outsideStopInput } from "../stop-input.ts";
import { ControlAdmissions, type WaitForComposerClearance } from "./admission.ts";
import { AdmissionScan } from "./admission-scan.ts";
import { InputQueueBudget } from "./budget.ts";
import { combineInputTargetWatches, createQueuedOperation } from "./submission.ts";
import type { ControlQueueError } from "./traits.ts";
import { ControlCancellation, controlOperationTraits, overtakesReadiness } from "./traits.ts";
import type {
  AdmitOperation,
  Cancel,
  InputTargetWatchOptions,
  PendingOperation,
  QueuedOperation,
  WaitForInputTarget,
  WatchInputTarget,
} from "./types.ts";
/** Shared mutable state for the serialized control queue. */
export abstract class ControlQueueState {
  protected readonly queue: QueuedOperation[] = [];
  protected ready = false;
  protected everReady = false;
  protected closed = false;
  protected readinessEpoch = 0;
  protected bypassable = 0; // Includes raw messages that can overtake after startup.
  protected inFlight: QueuedOperation | undefined;
  protected submitAbort: AbortController | undefined;
  protected readonly budget = new InputQueueBudget();
  private preparationAbort: AbortController | undefined;
  protected readonly cancellation = new ControlCancellation();
  protected readonly stoppedError: ControlQueueError;
  private readonly loopHolds = new Set<object>();
  protected readonly scan = new AdmissionScan();
  protected readonly admissions: ControlAdmissions;
  protected constructor(stoppedError: ControlQueueError, admit?: AdmitOperation) {
    this.stoppedError = stoppedError;
    this.admissions = new ControlAdmissions(
      admit,
      () => {
        this.scan.reset();
        this.drain();
      },
      (operation, error) => this.cancelOperation(operation, error),
    );
  }
  /** Keep due loops behind the ergonomic owner without blocking its own recovery. */
  holdLoops(): () => void {
    const hold = {};
    if (this.ready && this.loopHolds.size === 0) this.scan.reset();
    this.loopHolds.add(hold);
    return () => {
      if (this.loopHolds.delete(hold)) {
        if (this.ready && this.loopHolds.size === 0) this.scan.reset();
        this.drain();
      }
    };
  }
  protected nextDispatchIndex(): number {
    const { queue, admissions, ready, everReady } = this;
    if (admissions.waitingForComposer) return -1;
    const loopsHeld = this.loopHolds.size > 0;
    if (admissions.size > 0)
      return this.scan.select(queue, admissions, { ready, everReady, loopsHeld });
    if (ready) return loopsHeld ? this.scan.findIndex(queue, (op) => op.origin.kind !== "loop") : 0;
    return this.bypassable > 0
      ? this.scan.findIndex(queue, (op) => overtakesReadiness(op, everReady))
      : -1;
  }

  protected setReady(ready: boolean): void {
    if (this.ready !== ready) this.scan.reset();
    this.ready = ready;
  }

  protected takeQueued(index: number): QueuedOperation {
    this.scan.removed(index);
    return this.queue.splice(index, 1)[0] as QueuedOperation;
  }

  protected restoreTargetWait(
    operation: QueuedOperation,
    skipped: readonly QueuedOperation[],
  ): void {
    this.inFlight = undefined;
    const index = skipped.reduce((next, prior) => Math.max(next, this.queue.indexOf(prior) + 1), 0);
    this.queue.splice(index, 0, operation);
    if (overtakesReadiness(operation, true)) this.bypassable++;
    this.scan.reset();
    this.drain();
  }
  markReady(): void {
    if (this.closed) return;
    this.everReady = true;
    this.setReady(true);
    this.readinessEpoch += 1;
    this.drain();
  }
  suspendReadiness(): void {
    this.setReady(false);
    this.readinessEpoch += 1;
  }
  close(): void {
    outsideStopInput(() => this.closeQueue());
  }

  private closeQueue(): void {
    this.closed = true;
    this.loopHolds.clear();
    const error = this.stoppedError();
    const settling = this.inFlight;
    if (settling && !this.cancellation.retainOnClose(settling, error)) {
      this.inFlight = undefined;
      this.budget.release(settling);
      settling.reject(error);
    }
    this.submitAbort?.abort(error);
    this.bypassable = 0;
    for (const operation of this.queue.splice(0)) {
      this.budget.release(operation);
      this.admissions.cancel(operation, error);
      this.cancellation.remove(operation);
      operation.reject(error);
    }
  }
  watchInputTarget: WatchInputTarget | undefined;
  waitForInputTarget: WaitForInputTarget | undefined;
  waitForComposerClearance?: WaitForComposerClearance;
  addInputTargetWatch(watch?: WatchInputTarget, options?: InputTargetWatchOptions): void {
    this.watchInputTarget = combineInputTargetWatches(this.watchInputTarget, watch, options);
  }
  protected enqueue(op: PendingOperation, cancel?: Cancel): Promise<void> {
    if (this.closed) return Promise.reject(this.stoppedError());
    const { operation, promise, reject } = createQueuedOperation(op);
    try {
      this.budget.reserve(operation);
    } catch (error) {
      reject(error);
      return promise;
    }
    const admit = (guard?: Cancel) => {
      outsideStopInput(() => {
        this.queue.push(operation);
        if (overtakesReadiness(operation, true)) this.bypassable += 1;
        if (guard)
          this.cancellation.listen(operation, guard, (err) => this.cancelOperation(operation, err));
        if (!guard?.signal.aborted) this.drain();
      });
      return promise;
    };
    const { kind, attach, inputTargetTimeout } = op;
    const traits = controlOperationTraits[kind];
    const inputTarget = traits.inputTarget === "forced_prompt" && !attach ? "force" : "verified";
    return this.watchInputTarget && traits.reportsCallerSubmission && traits.inputTarget
      ? this.watchInputTarget(cancel, admit, { inputTargetTimeout, inputTarget })
      : admit(cancel);
  }
  protected settle(operation: QueuedOperation, finish: () => void): void {
    if (this.inFlight !== operation) return;
    this.inFlight = undefined;
    this.budget.release(operation);
    this.cancellation.remove(operation);
    finish();
    this.drain();
  }
  protected armAbort(): AbortSignal {
    this.submitAbort?.abort();
    this.submitAbort = new AbortController();
    return this.submitAbort.signal;
  }

  /** Deadlines cancel pre-operation cleanup without revoking an active dialog owner. */
  protected prepareSignal(closed: AbortSignal): AbortSignal {
    this.preparationAbort = new AbortController();
    return AbortSignal.any([closed, this.preparationAbort.signal]);
  }

  protected abstract drain(): void;
  private cancelOperation(operation: QueuedOperation, error: Error): void {
    outsideStopInput(() => this.cancelOwnedOperation(operation, error));
  }

  private cancelOwnedOperation(operation: QueuedOperation, error: Error): void {
    const index = this.queue.indexOf(operation);
    if (index >= 0) {
      this.takeQueued(index);
      this.budget.release(operation);
      this.admissions.cancel(operation, error);
      if (overtakesReadiness(operation, true)) this.bypassable -= 1;
      this.cancellation.remove(operation);
      operation.reject(error);
      // Admission may fail synchronously while selecting: never recurse through a backlog.
      queueMicrotask(() => this.drain());
    } else if (operation.run) this.preparationAbort?.abort(error);
    else {
      // Settled operations have no listener; an operation absent from the queue is active.
      this.cancellation.mark(operation, error);
      this.submitAbort?.abort(error);
    }
  }
}
