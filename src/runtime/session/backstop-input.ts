/**
 * A bracketed paste the initial-readiness backstop's release sends goes to a screen Elwood did
 * not recognize. After Enter, a native submit echo or an unpaired Stop confirms one eligible
 * paste in FIFO order. A new session learns its Claude transcript or Codex rollout path from a
 * hook, so that file cannot independently confirm the submission. Each unconfirmed paste gets
 * one content-free warning after 30 seconds (PRD §5.3, §5.7, C-API-77).
 */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { runContained } from "../../core/contained.ts";
import type { PasteGuard } from "../../core/input/index.ts";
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
import type { PasteRecoveryRevocation } from "./paste-recovery.ts";

/**
 * The live session itself, not a stand-in: its adapter's paste-echo reader is registered on
 * this object (`acceptanceSignalForSession`), and any other object gets the exact-match default.
 */
export type BackstopInputSession = {
  readonly elwoodSessionId: string;
  readonly closing: { readonly signal: AbortSignal };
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
    PasteRecoveryRevocation,
    "nativeSubmissions" | "stopFollowsSubmit"
  >;
  readonly emitWarnings: (warnings: readonly ElwoodWarningEvent[]) => void;
};

const dropWrite = () => undefined;

/** Track entered pastes by digest, in physical Enter order, under a single hook listener. */
function createConfirmationTracker(
  session: BackstopInputSession,
  hooks: BackstopInputHooks,
  options: BackstopInputOptions,
) {
  const closing = session.closing.signal;
  // FIFO sends wait pasteSettleDelayMs before Enter. That cadence bounds how many deadlines
  // overlap during backstopInputConfirmMs; each retains only a fixed-size digest.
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
  return (digest: string, submissions: number): void => {
    if (byPrompt.size === 0) {
      stopHooks = hooks.on("hook", onHook);
      closing.addEventListener("abort", cancelAll, { once: true });
    }
    const watches = byPrompt.get(digest) ?? new Set<Unsubscribe>();
    const end = () => {
      clearTimeout(timer);
      eligibleForStop.delete(end);
      watches.delete(end);
      if (watches.size === 0) byPrompt.delete(digest);
      if (byPrompt.size === 0) {
        stopHooks();
        closing.removeEventListener("abort", cancelAll);
      }
    };
    const timer = setTimeout(() => {
      end();
      runContained(() =>
        options.emitWarnings([
          backstopInputUnconfirmedWarning(session.elwoodSessionId, options.agent),
        ]),
      );
    }, backstopInputConfirmMs);
    timer.unref();
    watches.add(end);
    byPrompt.set(digest, watches);
    if (options.submissionOrder.nativeSubmissions === submissions) eligibleForStop.add(end);
  };
}

/**
 * Wrap a session's paste guard. The release's ownership is read as each paste is written, and
 * the watch starts at that paste's first Enter, never a recovery retry's, so a hook from before
 * it confirms nothing.
 */
export function watchBackstopInput(
  guard: PasteGuard,
  session: BackstopInputSession,
  hooks: BackstopInputHooks,
  options: BackstopInputOptions,
): PasteGuard {
  const watch = createConfirmationTracker(session, hooks, options);
  let staged: { readonly digest: string; readonly submissions: number } | undefined;
  return {
    ...guard,
    observePaste: (payload, empty) => {
      const observe = guard.observePaste?.(payload, empty);
      // The adapter registers its echo reader after construction and before any paste.
      staged = options.releaseOwnsFrame()
        ? {
            digest: acceptanceSignalForSession(session).pastedDigest(payload),
            submissions: options.submissionOrder.nativeSubmissions,
          }
        : undefined;
      if (!(staged && backstopInputDroppedForTests())) return observe;
      return (data) => observe?.(data, dropWrite);
    },
    beforeEnter: () => {
      guard.beforeEnter?.();
      if (staged && !session.closing.signal.aborted) watch(staged.digest, staged.submissions);
      staged = undefined;
    },
  };
}
