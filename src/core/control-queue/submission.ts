/** Preserve physical evidence separately from initial and replay ergonomic turn notification (PRD §5.3, C-ATTN-02). */
import { runContained } from "../contained.ts";
import { toError } from "../errors.ts";
import {
  type SubmissionWrites,
  submissionRejection,
  throwIfImageOwnerRevoked,
  trackSubmissionWrites,
} from "../input/submission-writes.ts";
import {
  type ControlOperationTraits,
  type ControlSubmitMode,
  controlOperationTraits,
} from "./traits.ts";
import type {
  Cancel,
  ControlSubmissionOrigin,
  ControlSubmitter,
  InputTargetWatchOptions,
  MessageWriteGuard,
  PendingOperation,
  QueuedOperation,
  WaitForInputTarget,
  WatchInputTarget,
} from "./types.ts";

/** Budget rejection uses the raw callback. Text cancellation reports its final dispatch stage. */
export function createQueuedOperation(op: PendingOperation) {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const writes: SubmissionWrites | undefined = op.run ? undefined : { dispatchStage: "none" };
  const operation: QueuedOperation = {
    ...op,
    writes,
    resolve,
    reject: writes ? (error) => reject(submissionRejection(error, writes.dispatchStage)) : reject,
  };
  return { operation, promise, reject };
}

export function submissionMode(
  operation: QueuedOperation,
  traits: ControlOperationTraits,
): ControlSubmitMode {
  return operation.origin.kind === "caller" && operation.origin.awaitInputConsumption
    ? "awaited_input"
    : traits.submitMode;
}

export function submissionCallback(
  operation: QueuedOperation,
  traits: ControlOperationTraits,
  physicalSubmitted: (() => void) | undefined,
  turnStarted: (origin: ControlSubmissionOrigin) => void,
): (() => void) | undefined {
  const origin = operation.origin;
  if (!traits.reportsCallerSubmission || origin.kind !== "caller") return undefined;
  if (!(physicalSubmitted || origin.awaitInputConsumption || operation.onSubmitted))
    return undefined;
  return () => {
    if (physicalSubmitted) runContained(physicalSubmitted);
    if (operation.onSubmitted) runContained(operation.onSubmitted);
    if (origin.awaitInputConsumption) runContained(() => turnStarted(origin));
  };
}

export function notifySubmissionStart(
  operation: QueuedOperation,
  traits: ControlOperationTraits,
  turnStarted: (origin: ControlSubmissionOrigin) => void,
): void {
  if (
    traits.reportsCallerSubmission &&
    operation.origin.kind === "caller" &&
    !operation.origin.awaitInputConsumption
  )
    runContained(() => turnStarted(operation.origin));
}

/** Preserve the earlier watcher when a session adds its startup hold. */
export function combineInputTargetWatches(
  prior: WatchInputTarget | undefined,
  next: WatchInputTarget | undefined,
  defaults?: InputTargetWatchOptions,
): WatchInputTarget | undefined {
  const combined: WatchInputTarget | undefined =
    prior && next
      ? (cancel, send, options) => next(cancel, (guard) => prior(guard, send, options), options)
      : (next ?? prior);
  if (!combined || defaults?.inputTargetTimeout === undefined) return combined;
  return (cancel, send, options) =>
    combined(cancel, send, {
      ...options,
      inputTargetTimeout: options?.inputTargetTimeout ?? defaults.inputTargetTimeout,
    });
}

/** Apply the session watcher only to sends that need native target verification. */
export function watchQueuedTarget(
  watch: WatchInputTarget | undefined,
  { kind, attach, inputTargetTimeout }: PendingOperation,
  cancel: Cancel | undefined,
  admit: (cancel?: Cancel) => Promise<void>,
): Promise<void> {
  const traits = controlOperationTraits[kind];
  const inputTarget = traits.inputTarget === "forced_prompt" && !attach ? "force" : "verified";
  return watch && traits.reportsCallerSubmission && traits.inputTarget
    ? watch(cancel, admit, { inputTargetTimeout, inputTarget })
    : admit(cancel);
}

/** Wait inside the queue slot, using the native target requirements of this operation. */
export function withInputTarget(
  wait: WaitForInputTarget | undefined,
  traits: ControlOperationTraits,
  signal: AbortSignal,
  submit: () => Promise<void>,
): Promise<void> {
  const start = () => {
    signal.throwIfAborted();
    return submit();
  };
  const pending = traits.inputTarget && wait?.(signal, traits.inputTarget);
  return pending ? pending.then(start) : start();
}

/** Attachment completion and physical writes remain outside the caller's Stop scope. */
export async function submitControl(
  operation: QueuedOperation,
  traits: ControlOperationTraits,
  signal: AbortSignal,
  submit: ControlSubmitter,
  beginSubmission: () => void,
  onCallerInputSubmitted: (() => void) | undefined,
  onTurnStarted: (origin: ControlSubmissionOrigin) => void,
  messageWriteGuard?: MessageWriteGuard,
): Promise<void> {
  const mode = submissionMode(operation, traits);
  const writes = operation.writes;
  trackSubmissionWrites(signal, writes);
  try {
    let textSignal = signal;
    if (operation.attach) {
      if (mode === "awaited_input" && writes) writes.imageDraft = {};
      await operation.attach(signal);
      if (signal.aborted) throw toError(signal.reason);
      const owner = throwIfImageOwnerRevoked(signal);
      if (owner) {
        textSignal = AbortSignal.any([signal, owner]);
        trackSubmissionWrites(textSignal, writes);
      }
      beginSubmission();
    }
    const onSubmitted = submissionCallback(
      operation,
      traits,
      onCallerInputSubmitted,
      onTurnStarted,
    );
    await submit(
      operation.input,
      mode,
      textSignal,
      onSubmitted,
      operation.beforeEnter,
      ...(messageWriteGuard ? [messageWriteGuard] : []),
    );
  } catch (error) {
    if (!signal.aborted) throwIfImageOwnerRevoked(signal);
    throw error;
  }
}
