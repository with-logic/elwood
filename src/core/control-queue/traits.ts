/** Static operation kinds, readiness, and submission traits for the control queue (PRD §5.3). */

import { SubmissionAbortedError } from "../errors.ts";
import { outsideStopInput } from "../stop-input.ts";
import type { Cancel, QueuedOperation } from "./types.ts";

export type ControlQueueError = () => Error;
export type PasteSubmitMode =
  | "pasted_input"
  | "unchecked_prompt"
  | "forced_prompt"
  | "raw_message"
  | "guidance"
  | "awaited_input";
/**
 * Ordinary pasted input and commands settle after physical Enter. Awaited ergonomic
 * input retains the queue and composer until fresh positive native empty-input evidence.
 */
export type ControlSubmitMode = "command" | PasteSubmitMode;
/** Selects what the next writer needs to know about the settled native target. */
export type InputTargetPolicy = "composer" | "forced_prompt" | "prior_draft";
export type TextSubmissionKind =
  | "message"
  | "raw_message"
  | "guidance"
  | "prompt"
  | "unchecked_prompt"
  | "forced_prompt";
export type ExclusiveControlKind = "compact" | "list_models" | "set_model" | "login";
export type ControlOperationKind = TextSubmissionKind | ExclusiveControlKind;

/**
 * When an operation may leave the readiness queue's holding lane.
 * - `"ready"`: only once the session is ready (ergonomic input, loops, persona, compact).
 * - `"after_initial_readiness"`: once ready has occurred, even while a turn runs (raw messages).
 * - `"always"`: immediately, even before readiness (prompts, picker commands).
 * - `"running_after_ready"`: once ready, OR — after the session has been ready
 *   at least once — during a live turn the caller is intervening in (guidance).
 */
export type ReadinessPolicy =
  | "ready"
  | "always"
  | "running_after_ready"
  | "after_initial_readiness";

/** Exhaustively decide which operations may dispatch before the next readiness. */
function dispatchesWhileNotReady(
  policy: ReadinessPolicy,
  mayBypass: boolean,
  everReady: boolean,
): boolean {
  switch (policy) {
    case "always":
      return true;
    case "after_initial_readiness":
      return everReady;
    case "running_after_ready":
      return mayBypass;
    case "ready":
      return false;
  }
}

/** The bypass-eligibility shape `overtakesReadiness` reads. */
export type OvertakeCandidate = {
  readonly kind: ControlOperationKind;
  readonly mayBypassReadiness: boolean;
};

/** Whether a queued operation may dispatch even though the session is not ready. */
export function overtakesReadiness(op: OvertakeCandidate, everReady: boolean): boolean {
  return dispatchesWhileNotReady(
    controlOperationTraits[op.kind].readiness,
    op.mayBypassReadiness,
    everReady,
  );
}

export type ControlOperationTraits = {
  // True when dispatching this operation submits `caller_submitted` evidence via
  // the queue's turn-started callback. This holds for guidance even when it
  // intervenes in an EXISTING turn, so it is named for its effect (reporting a
  // caller submission), not for "starting" a turn.
  readonly reportsCallerSubmission: boolean;
  readonly consumesReadiness: boolean;
  /** Selects the native target check before the queue leaves preparation. */
  readonly inputTarget?: InputTargetPolicy;
  readonly readiness: ReadinessPolicy;
  readonly submitMode: ControlSubmitMode;
};

type OperationTraitMap = {
  readonly [Kind in ControlOperationKind]: ControlOperationTraits &
    (Kind extends "unchecked_prompt"
      ? { inputTarget?: never }
      : { inputTarget: InputTargetPolicy });
};

/** All explicit prompts can pass the readiness queue. Their writer selects the target checks. */
const explicitPrompt = {
  reportsCallerSubmission: true,
  consumesReadiness: true,
  readiness: "always",
} as const;
export const controlOperationTraits: OperationTraitMap = {
  message: {
    reportsCallerSubmission: true,
    consumesReadiness: true,
    inputTarget: "composer",
    readiness: "ready",
    submitMode: "pasted_input",
  },
  raw_message: {
    reportsCallerSubmission: true,
    consumesReadiness: true,
    inputTarget: "composer",
    readiness: "after_initial_readiness",
    submitMode: "raw_message",
  },
  guidance: {
    reportsCallerSubmission: true,
    consumesReadiness: true,
    inputTarget: "composer",
    readiness: "running_after_ready",
    submitMode: "guidance",
  },
  prompt: { ...explicitPrompt, inputTarget: "composer", submitMode: "pasted_input" },
  forced_prompt: { ...explicitPrompt, inputTarget: "forced_prompt", submitMode: "forced_prompt" },
  unchecked_prompt: { ...explicitPrompt, submitMode: "unchecked_prompt" },
  // Slash commands consume no readiness because they have no turn-completion hook to restore it.
  compact: {
    reportsCallerSubmission: false,
    consumesReadiness: false,
    inputTarget: "prior_draft",
    readiness: "ready",
    submitMode: "command",
  },
  list_models: {
    reportsCallerSubmission: false,
    consumesReadiness: false,
    inputTarget: "prior_draft",
    readiness: "always",
    submitMode: "command",
  },
  set_model: {
    reportsCallerSubmission: false,
    consumesReadiness: false,
    inputTarget: "prior_draft",
    readiness: "always",
    submitMode: "command",
  },
  // `/login` recovery: a picker command that must dispatch even while the session
  // is not ready (login has lapsed, so it may never reach `ready` on its own).
  login: {
    reportsCallerSubmission: false,
    consumesReadiness: false,
    inputTarget: "prior_draft",
    readiness: "always",
    submitMode: "command",
  },
};

/** Owns abort-listener cleanup and the one in-flight cancellation marker. */
export class ControlCancellation {
  private readonly hooks = new Map<QueuedOperation, () => void>();
  private cancelled: { operation: QueuedOperation; error: Error } | undefined;

  listen(operation: QueuedOperation, cancel: Cancel, drop: (error: Error) => void): void {
    const listener = () => outsideStopInput(() => drop(cancel.error()));
    cancel.signal.addEventListener("abort", listener, { once: true });
    this.hooks.set(operation, () => cancel.signal.removeEventListener("abort", listener));
    if (cancel.signal.aborted) listener();
  }

  mark(operation: QueuedOperation, error: Error): void {
    this.cancelled = { operation, error };
  }

  errorFor(operation: QueuedOperation): Error | undefined {
    return this.cancelled?.operation === operation ? this.cancelled.error : undefined;
  }

  remove(operation: QueuedOperation): void {
    this.hooks.get(operation)?.();
    this.hooks.delete(operation);
    if (this.cancelled?.operation === operation) this.cancelled = undefined;
  }

  /** An earlier caller abort retains the active slot long enough to report physical dispatch. */
  retainOnClose(operation: QueuedOperation, stopped: Error): boolean {
    const error = this.errorFor(operation);
    this.remove(operation);
    const aborted = error instanceof SubmissionAbortedError;
    if (!(aborted || operation.settleAfterWrite)) return false;
    this.mark(operation, aborted ? error : stopped);
    return true;
  }
}
