/**
 * A bracketed paste the initial-readiness backstop's release sends goes to a screen Elwood did
 * not recognize, so only the agent's own hooks confirm it, after its first Enter: a
 * `UserPromptSubmit` echoing it, or a `Stop` before any other submission's `UserPromptSubmit`.
 * The screen does not, nor does the session log, whose path a new session learns from a hook.
 * With neither within 30 seconds of that Enter, one content-free `backstop_input_unconfirmed`
 * warning for that paste (PRD §5.3, §5.7, C-API-77).
 */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { runContained } from "../../core/contained.ts";
import type { PasteGuard } from "../../core/input/index.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";
import type { TurnBoundaryHook } from "../../core/simple/turn-types.ts";
import type { ElwoodWarningEvent, Unsubscribe } from "../../core/types.ts";
import {
  backstopInputConfirmMs,
  backstopInputUnconfirmedWarning,
} from "../../core/warnings/backstop-input.ts";
import { backstopInputDroppedForTests } from "./backstop-input-seam.ts";
import { digestPrompt } from "./prompt-digest.ts";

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
  readonly nativeSubmissions: () => number;
  readonly emitWarnings: (warnings: readonly ElwoodWarningEvent[]) => void;
};

const dropWrite = () => undefined;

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
  const closing = session.closing.signal;
  // FIFO physical sends each spend 150 ms settling before Enter. The 30 s window therefore
  // bounds the number of deadlines, and each retains only a fixed-size digest.
  const byPrompt = new Map<string, Set<Unsubscribe>>();
  const eligibleForStop = new Set<Unsubscribe>();
  let stopHooks: Unsubscribe;
  let staged: { readonly digest: string; readonly submissions: number } | undefined;

  const cancelAll = () => {
    for (const watches of byPrompt.values()) for (const end of watches) end();
  };
  const onHook = (hook: TurnBoundaryHook) => {
    if (hook.hook_event_name === "Stop") {
      for (const end of eligibleForStop) end();
      return;
    }
    const echo = acceptanceSignalForSession(session).submittedText(hook);
    if (echo === undefined) return;
    eligibleForStop.clear();
    const matching = byPrompt.get(digestPrompt(echo));
    if (matching) for (const end of matching) end();
  };
  function watch(digest: string, submissions: number): void {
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
    if (options.nativeSubmissions() === submissions) eligibleForStop.add(end);
  }

  return {
    ...guard,
    observePaste: (payload, empty) => {
      const observe = guard.observePaste?.(payload, empty);
      // The adapter registers its echo reader after construction and before any paste.
      staged = options.releaseOwnsFrame()
        ? {
            digest: digestPrompt(acceptanceSignalForSession(session).pastedText(payload)),
            submissions: options.nativeSubmissions(),
          }
        : undefined;
      if (!(staged && backstopInputDroppedForTests())) return observe;
      return (data) => observe?.(data, dropWrite);
    },
    beforeEnter: () => {
      guard.beforeEnter?.();
      if (staged && !closing.aborted) watch(staged.digest, staged.submissions);
      staged = undefined;
    },
  };
}
