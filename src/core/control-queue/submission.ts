/** Preserve physical evidence separately from initial and replay ergonomic turn notification (PRD §5.3, C-ATTN-02). */
import { runContained } from "../contained.ts";
import { toError } from "../errors.ts";
import type { ControlOperationTraits, ControlSubmitMode, InputTargetPolicy } from "./traits.ts";
import type {
  ControlSubmissionOrigin,
  ControlSubmitter,
  MessageWriteGuard,
  QueuedOperation,
  WatchInputTarget,
} from "./types.ts";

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
): WatchInputTarget | undefined {
  if (!(prior && next)) return next ?? prior;
  return (cancel, send) => next(cancel, (guard) => prior(guard, send));
}

/** Wait inside the queue slot, using the native target requirements of this operation. */
export function withInputTarget(
  wait: ((signal: AbortSignal, policy: InputTargetPolicy) => Promise<void> | undefined) | undefined,
  traits: ControlOperationTraits,
  signal: AbortSignal,
  submit: () => Promise<void>,
): Promise<void> {
  const start = () => {
    signal.throwIfAborted();
    return submit();
  };
  const pending = wait?.(signal, traits.inputTarget);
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
  if (operation.attach) {
    await operation.attach(signal);
    if (signal.aborted) throw toError(signal.reason);
    beginSubmission();
  }
  const onSubmitted = submissionCallback(operation, traits, onCallerInputSubmitted, onTurnStarted);
  await submit(
    operation.input,
    submissionMode(operation, traits),
    signal,
    onSubmitted,
    operation.beforeEnter,
    ...(messageWriteGuard ? [messageWriteGuard] : []),
  );
}
