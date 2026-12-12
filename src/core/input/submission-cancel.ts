/** Bind public cancellation and private ergonomic control to the queue (PRD §5.3/§5.8). */
import { addAbortListener } from "node:events";
import type { ControlSendOptions } from "../control-queue/index.ts";
import { SubmissionAbortedError, toError } from "../errors.ts";
import type { SendOptions } from "../images/types.ts";
import { assertStopInput } from "../stop-input.ts";
import { submissionTimeout } from "./submission-writes.ts";

export function assertSendNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new SubmissionAbortedError("none");
}

export function submissionStartError(
  session: Parameters<typeof assertStopInput>[0],
  signal?: AbortSignal,
): Error | undefined {
  try {
    assertSendNotAborted(signal);
    assertStopInput(session);
  } catch (error) {
    return submissionTimeout(toError(error), "none");
  }
  return undefined;
}

/** Cancel just this facade caller's wait for a shared lazy startup. */
export function waitForSendLaunch<T>(launched: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return launched;
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const listener = addAbortListener(signal, () => reject(new SubmissionAbortedError("none")));
  void launched.then(resolve, reject).then(() => listener[Symbol.dispose]());
  return promise;
}

/** Private argument for startup persona sends, which still wait for readiness. */
export const startupPersonaInput: SendOptions = Object.freeze({});

export function messageKind(options?: SendOptions): "message" | "raw_message" {
  return options === startupPersonaInput || isErgonomicSubmission(options)
    ? "message"
    : "raw_message";
}

const awaitedControls = new WeakMap<SendOptions, ControlSendOptions>();

export function cancellableSubmission(
  options: SendOptions | undefined,
  signal: AbortSignal,
  onSubmitted?: () => void,
): SendOptions {
  const submissionOptions = { ...options };
  awaitedControls.set(submissionOptions, {
    origin: { kind: "caller", awaitInputConsumption: true },
    settleAfterWrite: true,
    ...(onSubmitted ? { onSubmitted } : {}),
    cancel: {
      signal,
      error: () =>
        signal.reason instanceof Error ? signal.reason : new Error("Turn input cancelled."),
    },
  });
  return submissionOptions;
}

/** Identifies options originating with the ergonomic send or stream helper. */
export function isErgonomicSubmission(options?: SendOptions): boolean {
  return options !== undefined && awaitedControls.has(options);
}

export function submissionControlOptions(options?: SendOptions): ControlSendOptions {
  const internal = options && awaitedControls.get(options);
  const signal = options?.signal;
  const cancel = signal && { signal, error: () => new SubmissionAbortedError("none") };
  return {
    ...(cancel && { cancel }),
    ...internal,
    inputTargetTimeout: options?.inputTargetTimeout,
  };
}
