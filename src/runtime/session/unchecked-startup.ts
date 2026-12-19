/** Bound one unchecked prompt's startup wait without changing session readiness (C-API-80). */
import { deadlineClock, scheduleDeadline } from "../../core/timers.ts";
import { observeLaunchHandoff } from "../../terminal/launch/handoff.ts";
import type { InitialReadinessHold } from "../readiness/gate.ts";
import type { AttachTask } from "./image-attach.ts";
import type { SessionLifecycle } from "./lifecycle.ts";

const startupClock = {
  ...deadlineClock,
  setTimer: (tick: () => void, ms: number) => setTimeout(tick, ms).unref(),
};

/** Queue and budget immediately; perform the wait before staging images or text in this slot. */
export function withStartupWait(
  terminal: SessionLifecycle["terminal"],
  firstReady: AbortSignal,
  waitMs: number | undefined,
): (attach?: AttachTask) => AttachTask | undefined {
  if (firstReady.aborted || waitMs === undefined) return (attach) => attach;
  const queuedAtMs = performance.now();
  return (attach) => async (signal) => {
    const ended = AbortSignal.any([firstReady, signal]);
    if (!ended.aborted) {
      const { promise, resolve } = Promise.withResolvers<void>();
      const listeners = new AbortController();
      let cancelDeadline: (() => void) | undefined;
      ended.addEventListener("abort", () => resolve(), { signal: listeners.signal });
      observeLaunchHandoff(
        terminal.xterm,
        (handoffAtMs) => {
          const deadlineAtMs = Math.max(queuedAtMs, handoffAtMs) + waitMs;
          const initialDelayMs = deadlineAtMs - performance.now();
          if (initialDelayMs <= 0) resolve();
          else
            cancelDeadline = scheduleDeadline(
              { deadlineAtMs, initialDelayMs },
              resolve,
              startupClock,
            );
        },
        listeners.signal,
      );
      await promise;
      listeners.abort();
      cancelDeadline?.();
    }
    signal.throwIfAborted();
    await attach?.(signal);
  };
}

/** Ordinary writes honor public blocking status. Before first readiness, an unchecked prompt
 * may bypass an unrecognized-startup-only hold. An owned rollout end checks the live holds.
 * An interrupt retry also respects an active model picker outside the queue (C-API-38). */
export type InputGateCheck = "unchecked_startup" | "verified_rollout_end" | "interrupt_retry";

/** Retain modal, question and shutdown arbitration while bypassing the startup screen check. */
export function blocksSessionInput(
  session: Pick<
    SessionLifecycle,
    | "everReady"
    | "permissionAttention"
    | "inputBlocking"
    | "unrecognizedStartupOnly"
    | "automationInputBlocking"
    | "closing"
    | "status"
  >,
  hold: InitialReadinessHold | undefined,
  check: InputGateCheck | undefined,
): boolean {
  const bypassStartupRecognition = check === "unchecked_startup" && !session.everReady;
  const publicStatusHolds = check !== "verified_rollout_end" && session.status === "blocked";
  return (
    session.closing.signal.aborted ||
    session.automationInputBlocking ||
    session.permissionAttention?.holdsInput === true ||
    ((session.inputBlocking || publicStatusHolds) &&
      !(bypassStartupRecognition && session.unrecognizedStartupOnly)) ||
    (!bypassStartupRecognition && hold?.holdsWrites(session.everReady) === true)
  );
}

/** Preserve an earlier native dialog's latch across unfamiliar startup frames. */
export function onlyUnrecognizedStartup(
  active: Pick<
    SessionLifecycle,
    "inputBlocking" | "unrecognizedStartupOnly" | "automationInputBlocking"
  >,
  {
    unrecognizedStartupHold,
    nativeDialog,
  }: { readonly unrecognizedStartupHold: boolean; readonly nativeDialog: boolean },
): boolean {
  const currentHoldIsStartupOnly =
    unrecognizedStartupHold && !nativeDialog && !active.automationInputBlocking;
  const priorNativeHold = active.inputBlocking && active.unrecognizedStartupOnly !== true;
  return currentHoldIsStartupOnly && !priorNativeHold;
}
