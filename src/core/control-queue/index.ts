/** Serialized adapter controls with readiness semantics (PRD §5.3/§5.9). */
import { runContained } from "../contained.ts";
import { toError } from "../errors.ts";
import { outsideStopInput } from "../stop-input.ts";
import { ControlQueueState } from "./state.ts";
import { notifySubmissionStart, submitControl, withInputTarget } from "./submission.ts";
import {
  type ControlOperationKind,
  type ControlOperationTraits,
  type ControlQueueError,
  controlOperationTraits,
  type ExclusiveControlKind,
  overtakesReadiness,
} from "./traits.ts";
import type {
  AbortableQueueTask,
  AdmitOperation,
  Cancel,
  ControlSendOptions,
  ControlSubmissionOrigin,
  ControlSubmitter,
  MessageWriteGuard,
  QueueAdmissionWrapper,
  QueuedOperation,
} from "./types.ts";
import { UncheckedPriority, uncheckedPromptPriority } from "./unchecked-priority.ts";

export { type ControlSubmitMode, controlOperationTraits } from "./traits.ts";
export type { ControlSendOptions, ControlSubmissionOrigin, ControlSubmitter } from "./types.ts";

const callerOrigin: ControlSubmissionOrigin = { kind: "caller" };
export class ControlQueue extends ControlQueueState {
  private readonly submit: ControlSubmitter;
  private readonly priority = new UncheckedPriority();
  private readonly onTurnStarted: (origin: ControlSubmissionOrigin) => void;
  private readonly guidanceMayBypass: () => boolean;
  private readonly onCallerInputSubmitted: (() => void) | undefined;
  private readonly aroundOperation: QueueAdmissionWrapper | undefined;
  captureMessageWriteGuard?: () => MessageWriteGuard;
  constructor(
    submit: ControlSubmitter,
    stoppedError: ControlQueueError,
    onTurnStarted: (origin: ControlSubmissionOrigin) => void,
    guidanceMayBypass: () => boolean = () => false,
    onCallerInputSubmitted?: () => void,
    aroundOperation?: QueueAdmissionWrapper,
    admit?: AdmitOperation,
  ) {
    super(stoppedError, admit);
    this.submit = submit;
    this.aroundOperation = aroundOperation;
    this.onTurnStarted = onTurnStarted;
    this.guidanceMayBypass = guidanceMayBypass;
    this.onCallerInputSubmitted = onCallerInputSubmitted;
  }

  send(
    input: string,
    kind: ControlOperationKind,
    attach?: AbortableQueueTask,
    options: ControlSendOptions = {},
  ): Promise<void> {
    const mayBypassReadiness =
      controlOperationTraits[kind].readiness === "running_after_ready" &&
      this.everReady &&
      this.guidanceMayBypass();
    return this.enqueue(
      {
        input,
        kind,
        inputTargetTimeout: options.inputTargetTimeout,
        settleAfterWrite: options.settleAfterWrite === true,
        mayBypassReadiness,
        origin: options.origin ?? callerOrigin,
        ...(options.onSubmitted ? { onSubmitted: options.onSubmitted } : {}),
        ...(attach ? { attach } : {}),
        ...(options.beforeEnter ? { beforeEnter: options.beforeEnter } : {}),
      },
      options.cancel,
    );
  }

  runExclusive(
    kind: ExclusiveControlKind,
    run: AbortableQueueTask,
    cancel?: Cancel,
  ): Promise<void> {
    return this.enqueue(
      { input: "", kind, mayBypassReadiness: false, origin: callerOrigin, run },
      cancel,
    );
  }

  protected drain(): void {
    outsideStopInput(() => this.dispatchNext());
  }

  private preferredDispatchIndex(): number {
    if (this.inFlight) {
      if (this.queuedUncheckedPromptCount) this.priority.interruptTarget(this.queue);
      return -1;
    }
    const waiting = this.admissions.operationWaitingForComposer;
    const candidates = this.queuedUncheckedPromptCount ? this.queue : [];
    const preferred = this.priority.select(candidates, waiting);
    return preferred < 0 ? this.nextDispatchIndex() : preferred;
  }
  private dispatchNext(): void {
    if (this.queue.length === 0) return;
    const index = this.preferredDispatchIndex();
    if (index < 0) return;
    const operation = this.queue[index] as QueuedOperation;
    const state = this.admissions.prepare(operation);
    if (state !== "ready") {
      if (state === "waiting") queueMicrotask(() => this.drain());
      return;
    }
    if (!this.admissions.prepareInput(operation, this.waitForComposerClearance)) return;
    const skipped = this.waitForInputTarget ? this.queue.slice(0, index) : [];
    this.takeQueued(index);
    const around = this.admissions.takeWrapper(operation, this.aroundOperation);
    if (overtakesReadiness(operation, true)) this.bypassable -= 1;
    this.inFlight = operation;
    const traits = controlOperationTraits[operation.kind];
    const priorReady = this.ready;
    const epoch = this.readinessEpoch;
    let dispatched: Promise<void>;
    try {
      const workSignal = this.armAbort();
      const preparation = this.prepareSignal(workSignal);
      const submit = () => {
        if (!operation.attach) this.beginSubmission(operation, traits);
        return operation.run
          ? operation.run(workSignal)
          : submitControl(
              operation,
              traits,
              workSignal,
              this.submit,
              () => this.beginSubmission(operation, traits),
              this.onCallerInputSubmitted,
              this.onTurnStarted,
              operation.kind === "message" || operation.kind === "raw_message"
                ? this.captureMessageWriteGuard?.()
                : undefined,
            );
      };
      const wait =
        this.waitForInputTarget && this.priority.watch(operation, this.waitForInputTarget);
      const work = () => withInputTarget(wait, traits, preparation, submit);
      dispatched = around ? around(work, preparation, operation.origin) : work();
    } catch (error) {
      this.rollback(operation, priorReady, epoch, toError(error));
      return;
    }
    dispatched.then(
      () => this.commit(operation, traits),
      (error: unknown) => {
        const cancellation = this.cancellation.errorFor(operation);
        const restoreAfterYield =
          error === uncheckedPromptPriority && !this.closed && !cancellation;
        if (restoreAfterYield) {
          this.restoreRawTargetWait(operation, this.priority.restoreIndex(this.queue, skipped));
        } else this.rollback(operation, priorReady, epoch, cancellation ?? toError(error));
      },
    );
  }
  private beginSubmission(operation: QueuedOperation, traits: ControlOperationTraits): void {
    if (traits.consumesReadiness) this.setReady(false);
    notifySubmissionStart(operation, traits, this.onTurnStarted);
  }

  private commit(operation: QueuedOperation, traits: ControlOperationTraits): void {
    const error = this.cancellation.errorFor(operation);
    if (error || !traits.reportsCallerSubmission || operation.origin.kind !== "loop") {
      this.settle(operation, () => (error ? operation.reject(error) : operation.resolve()));
      return;
    }
    // Commit before observers can cancel. Let LoopDelivery report fired first,
    // releasing capacity now but retaining ordering through the running notification.
    this.cancellation.remove(operation);
    this.budget.release(operation);
    operation.resolve();
    queueMicrotask(() =>
      this.settle(operation, () => {
        if (!this.closed) runContained(() => this.onTurnStarted(operation.origin));
      }),
    );
  }

  private rollback(
    operation: QueuedOperation,
    priorReady: boolean,
    epoch: number,
    error: Error,
  ): void {
    if (!this.closed && this.readinessEpoch === epoch) this.setReady(priorReady);
    this.settle(operation, () => operation.reject(error));
  }
}
