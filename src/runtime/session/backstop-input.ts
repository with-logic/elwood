/**
 * A bracketed paste the initial-readiness backstop's release sends goes to a screen Elwood did
 * not recognize. After Enter, a native submit echo or an unpaired Stop confirms one eligible
 * paste in FIFO order. A new session learns its Claude transcript or Codex rollout path from a
 * hook, so that file cannot independently confirm the submission. Each unconfirmed paste gets
 * one content-free warning after 30 seconds (PRD §5.3, §5.7, C-API-77).
 */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { runContained } from "../../core/contained.ts";
import type {
  PasteConfirmation,
  PasteDispatch,
  PasteEnterOwner,
  PasteGuard,
} from "../../core/input/paste-guard.ts";
import {
  acceptanceSignalForSession,
  isNativePromptSubmit,
} from "../../core/simple/acceptance-signal.ts";
import type { TurnBoundaryHook } from "../../core/simple/turn-types.ts";
import type { ElwoodWarningEvent, Unsubscribe } from "../../core/types.ts";
import {
  backstopInputConfirmMs,
  backstopInputUnconfirmedWarning,
} from "../../core/warnings/backstop-input.ts";
import { backstopInputDroppedForTests } from "./backstop-input-seam.ts";
import type { PasteSubmissionTracker } from "./paste-submission-tracker.ts";

/**
 * The live session itself, not a stand-in: its adapter's paste-echo reader is registered on
 * this object (`acceptanceSignalForSession`), and any other object gets the exact-match default.
 */
export type BackstopInputSession = {
  readonly elwoodSessionId: string;
  readonly closing: { readonly signal: AbortSignal };
  readonly inputConfirmation?: PasteConfirmation;
  readonly submissionOrder?: PasteEnterOwner;
};

/** The session's hook stream, which is all the watch reads of its events. */
export type BackstopInputHooks = {
  on(event: "hook", handler: (event: TurnBoundaryHook) => void): Unsubscribe;
};

export type BackstopInputOptions = {
  readonly agent: ElwoodAgentKind;
  /** From the backstop's release until the CLI shows work or its configured composer. */
  readonly releaseOwnsFrame: () => boolean;
  /** Counted by the recovery listener even between writing a paste and its first Enter. */
  readonly submissionOrder: Pick<
    PasteSubmissionTracker,
    "nativeSubmissionCount" | "stopFollowsSubmit"
  >;
  readonly emitWarnings: (warnings: readonly ElwoodWarningEvent[]) => void;
};

const dropWrite = () => undefined;
const forwardWrite: PasteDispatch = (_data, dispatch) => dispatch();

/** Track entered pastes by digest, in physical Enter order, under a single hook listener. */
function createConfirmationTracker(
  session: BackstopInputSession,
  hooks: BackstopInputHooks,
  options: BackstopInputOptions,
) {
  const closing = session.closing.signal;
  // FIFO sends wait pasteSettleDelayMs before Enter. That cadence bounds how many deadlines
  // overlap during backstopInputConfirmMs. Each retains only a fixed-size digest.
  const byPrompt = new Map<string, Set<Unsubscribe>>();
  const eligibleForStop = new Set<Unsubscribe>();
  let stopHooks: Unsubscribe;

  const cancelAll = () => {
    for (const watches of byPrompt.values()) for (const end of watches) end();
  };
  const onHook = (hook: TurnBoundaryHook) => {
    if (hook.hook_event_name === "Stop") {
      if (!options.submissionOrder.stopFollowsSubmit) eligibleForStop.values().next().value?.();
      return;
    }
    if (!isNativePromptSubmit(hook)) return;
    const digest = acceptanceSignalForSession(session).submittedDigest(hook);
    eligibleForStop.clear();
    // Insertion order is Enter order. One echo can confirm only the oldest matching paste.
    byPrompt.get(digest)?.values().next().value?.();
  };
  return async (
    digest: string,
    nativeSubmissionCountAtPaste: number,
    dispatch: () => void | Promise<void>,
  ): Promise<void> => {
    if (byPrompt.size === 0) {
      stopHooks = hooks.on("hook", onHook);
      closing.addEventListener("abort", cancelAll, { once: true });
    }
    const watches = byPrompt.get(digest) ?? new Set<Unsubscribe>();
    let timer: NodeJS.Timeout | undefined;
    const end = () => {
      if (!watches.delete(end)) return;
      clearTimeout(timer);
      eligibleForStop.delete(end);
      if (watches.size === 0) byPrompt.delete(digest);
      if (byPrompt.size === 0) {
        stopHooks();
        closing.removeEventListener("abort", cancelAll);
      }
    };
    watches.add(end);
    byPrompt.set(digest, watches);
    if (options.submissionOrder.nativeSubmissionCount === nativeSubmissionCountAtPaste)
      eligibleForStop.add(end);
    try {
      await dispatch();
    } catch (error) {
      end();
      throw error;
    }
    // The write can synchronously deliver its echo or close the session.
    if (!watches.has(end)) return;
    timer = setTimeout(() => {
      end();
      runContained(() =>
        options.emitWarnings([
          backstopInputUnconfirmedWarning(session.elwoodSessionId, options.agent),
        ]),
      );
    }, backstopInputConfirmMs);
    timer.unref();
  };
}

/**
 * At each paste, select the backstop's delivery check if it owns the frame, or the
 * adapter's ordinary check otherwise. Both track the first physical Enter.
 */
export function watchSessionPastes(
  guard: PasteGuard,
  session: BackstopInputSession,
  hooks: BackstopInputHooks,
  options: BackstopInputOptions,
): PasteGuard {
  const watch = createConfirmationTracker(session, hooks, options);
  const capture = guard.captureRecovery;
  return {
    ...guard,
    ...(capture && {
      captureRecovery: (guidance) => {
        const recoveryCheck = capture(guidance);
        return session.inputConfirmation?.captureRecovery(recoveryCheck, guidance) ?? recoveryCheck;
      },
    }),
    observePaste: (payload, empty, purpose, prepared) => {
      const guidance = purpose === true;
      const observe = guard.observePaste?.(payload, empty, guidance);
      if (!options.releaseOwnsFrame())
        return (
          session.inputConfirmation?.observePaste(
            observe ?? forwardWrite,
            payload,
            guidance,
            prepared,
          ) ?? observe
        );
      const nativeSubmissionCountAtPaste = options.submissionOrder.nativeSubmissionCount;
      const dropped = backstopInputDroppedForTests();
      const forward = observe ?? forwardWrite;
      let firstEnter = true;
      return (data, dispatch) => {
        const write = dropped ? dropWrite : dispatch;
        if (data !== "\r" || !firstEnter || session.closing.signal.aborted)
          return forward(data, write);
        firstEnter = false;
        return forward(data, () => {
          const digest =
            prepared?.normalizedPromptDigest ??
            acceptanceSignalForSession(session).pastedDigest(payload);
          const owner = !dropped && session.submissionOrder;
          const enter = owner ? () => owner.enter(digest, guidance, dispatch, prepared) : write;
          return watch(digest, nativeSubmissionCountAtPaste, enter);
        });
      };
    },
  };
}
