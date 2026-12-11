/** Preserve physical evidence separately from initial and replay ergonomic turn notification (PRD §5.3, C-ATTN-02). */
import { runContained } from "../contained.ts";
import { toError } from "../errors.ts";
import type { ControlOperationTraits, ControlSubmitMode } from "./traits.ts";
import type {
  ControlSubmissionOrigin,
  ControlSubmitter,
  MessageWriteGuard,
  QueuedOperation,
  WatchInputTarget,
  WatchRawMessage,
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

/** Wait inside the queue slot before prompt, guidance or message input, including loops. */
export function withInputTarget(
  wait: ((signal: AbortSignal) => Promise<void> | undefined) | undefined,
  traits: ControlOperationTraits,
  signal: AbortSignal,
  submit: () => Promise<void>,
): Promise<void> {
  const pending = traits.reportsCallerSubmission ? wait?.(signal) : undefined;
  return pending ? pending.then(submit) : submit();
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
  captureMessageWriteGuard: () => MessageWriteGuard | undefined,
  watchRawMessage?: WatchRawMessage,
): Promise<void> {
  const rawMessage = operation.kind === "raw_message";
  const guard = rawMessage || operation.kind === "message" ? captureMessageWriteGuard() : undefined;
  if (operation.attach) {
    await operation.attach(signal);
    if (signal.aborted) throw toError(signal.reason);
    beginSubmission();
  }
  const onSubmitted = submissionCallback(operation, traits, onCallerInputSubmitted, onTurnStarted);
  const confirmation = rawMessage ? watchRawMessage?.(signal) : undefined;
  try {
    await submit(
      operation.input,
      submissionMode(operation, traits),
      signal,
      onSubmitted,
      confirmation
        ? (...args) => {
            confirmation.beforeEnter(...args);
            operation.beforeEnter?.(...args);
          }
        : operation.beforeEnter,
      ...(guard ? [guard] : []),
    );
    if (confirmation && !signal.aborted) {
      // The caller's Enter boundary is independent of the queue slot's confirmation hold.
      operation.resolve();
      await confirmation.wait();
    }
  } finally {
    confirmation?.dispose();
  }
}
