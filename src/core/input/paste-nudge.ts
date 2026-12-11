/** Shared native observation/retry engine with background or awaited ownership (PRD §5.3). */

import { runContained } from "../contained.ts";
import { elwoodError } from "../errors.ts";
import {
  captureWriteBlock,
  type InputTerminal,
  resizeWriteGuard,
  throwIfInputAborted,
  writeUnsafe,
} from "./abort.ts";
import type { EmptyComposerObserver } from "./clear-ack.ts";
import { enteredComposer, submittedComposer } from "./composer-owner.ts";
import { pasteNudgeAttempts, pasteObservationLimit } from "./constants.ts";
import {
  type PasteDraftLease,
  PasteDraftVerificationError,
  type PasteGuard,
} from "./paste-guard.ts";
import { RenderWakeup } from "./render-wakeup.ts";

type Observation =
  | "pending"
  | "accepted"
  | "exhausted"
  | "revoked"
  | "cancelled"
  | "legacy_done"
  | "paced";

/** The render probe captured just before the latest Enter, initial or recovery. */
type EnterRender = { probe?: (() => boolean) | undefined };

/**
 * Checks that a fresh frame after the latest Enter shows empty input other than the frame
 * from before the paste. Cleanup keeps the entered check as long as its draft, so these
 * closures are built here, apart from the payload that a staged predicate may hold.
 */
function consumptionChecks(
  guard: PasteGuard,
  enter: EnterRender,
  priorEmptyFrame: ReturnType<EmptyComposerObserver>,
) {
  const rendered = (requireProof: boolean) => enter.probe?.() ?? !requireProof;
  const consumed = (requireProof: boolean): boolean => {
    const empty = guard.emptyFrame?.();
    return rendered(requireProof) && !!empty && empty !== priorEmptyFrame;
  };
  /** Requires render proof, so input whose Enter was never captured is never consumed. */
  const entered = () => consumed(true);
  return { rendered, consumed, entered };
}

export function preparePasteNudges(
  terminal: InputTerminal,
  guard: PasteGuard | undefined,
  payload: string,
  signal: AbortSignal | undefined,
  delayMs: number,
  priorEmptyFrame: ReturnType<EmptyComposerObserver>,
  revoked: (() => boolean) | undefined,
  writeEnter: (prepare: () => void) => void | Promise<void>,
) {
  if (!guard) return undefined;
  const staged =
    "prepareStaged" in guard
      ? guard.prepareStaged(payload)
      : () => guard.staged(guard.snapshot(), payload);
  let retryAt = 0;
  const enter: EnterRender = {};
  const checks = consumptionChecks(guard, enter, priorEmptyFrame);
  const beforeEnter = () => {
    enter.probe = guard.captureRenderProgress?.();
    retryAt = Date.now() + delayMs;
  };
  let attempts = 0;
  let observations = 0;
  const retry = async (
    awaitInputConsumption: boolean,
    writeBlocked: () => boolean,
  ): Promise<Observation> => {
    if (signal?.aborted) return "cancelled";
    if (writeBlocked()) return "pending";
    if (awaitInputConsumption && Date.now() < retryAt) return "paced";
    if (attempts === pasteNudgeAttempts) return "exhausted";
    attempts += 1;
    await tryRecoveryEnter(() => writeEnter(beforeEnter), !awaitInputConsumption);
    return "pending";
  };
  const observe = async (awaitInputConsumption: boolean): Promise<Observation> => {
    const sameResize = resizeWriteGuard(terminal);
    const unsafe = await writeUnsafe(terminal, guard, signal, awaitInputConsumption);
    if (signal?.aborted) return "cancelled";
    const writeBlocked = captureWriteBlock(terminal, guard.blocked);
    // Hook evidence stops retries, but cannot itself release an awaited image draft.
    const recoveryRevoked = revoked?.();
    if (!awaitInputConsumption && recoveryRevoked) return "revoked";
    if (unsafe) return "pending";
    // A geometry-only token change cannot replace post-Enter rendered output.
    if (checks.consumed(awaitInputConsumption)) return "accepted";
    if (recoveryRevoked) return "revoked";
    const fresh = checks.rendered(awaitInputConsumption);
    if (!(fresh && staged())) return guard.emptyFrame ? "pending" : "legacy_done";
    return sameResize() ? retry(awaitInputConsumption, writeBlocked) : "pending";
  };
  const schedule = (onSettled?: () => void) => {
    const timer = setTimeout(() => {
      // This is background recovery after the caller's Enter has already settled.
      void nudge(onSettled).catch(() => {
        onSettled?.();
        runContained(() => guard.onRecoveryFailure?.());
      });
    }, delayMs);
    timer.unref?.();
  };
  const nudge = async (onSettled?: () => void) => {
    const result = await observe(false);
    observations += 1;
    if (
      result === "pending" &&
      attempts < pasteNudgeAttempts &&
      observations < pasteObservationLimit
    )
      schedule(onSettled);
    else onSettled?.();
  };
  const awaitEmptyInput = async (): Promise<boolean> => {
    const wakeup = new RenderWakeup(guard.subscribeRender);
    try {
      for (;;) {
        wakeup.consume();
        const result = await observe(true);
        throwIfInputAborted(signal);
        if (result === "accepted") return true;
        if (result === "exhausted") return false;
        await wakeup.wait(signal, result === "paced" ? retryAt - Date.now() : undefined);
      }
    } finally {
      wakeup.dispose();
    }
  };
  // Cleanup reads the same evidence after the wait ends.
  return { beforeEnter, start: schedule, awaitEmptyInput, enteredInputConsumed: checks.entered };
}

async function tryRecoveryEnter(
  writeEnter: () => void | Promise<void>,
  detached: boolean,
): Promise<void> {
  try {
    await writeEnter();
  } catch (error) {
    if (detached && error instanceof PasteDraftVerificationError) throw error;
    // An awaited submission still needs a fresh native consumption frame after the last write.
  }
}

/** The ergonomic lane retains the composer until the CLI has consumed the draft. */
export async function settlePastedPrompt(
  terminal: InputTerminal,
  awaitInputConsumption: boolean,
  nudges: ReturnType<typeof preparePasteNudges>,
  signal: AbortSignal | undefined,
  lease: PasteDraftLease | undefined,
  onSubmitted?: () => void,
): Promise<void> {
  if (!awaitInputConsumption) {
    submittedComposer(terminal);
    onSubmitted?.();
    nudges?.start(lease?.dispose);
    return;
  }
  enteredComposer(terminal, nudges?.enteredInputConsumed);
  onSubmitted?.();
  if (!(await nudges?.awaitEmptyInput()))
    throw elwoodError("wait_timeout", "Turn input remained staged after submission attempts.");
  throwIfInputAborted(signal);
  submittedComposer(terminal);
  lease?.dispose();
}
