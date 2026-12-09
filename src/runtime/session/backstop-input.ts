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
import { hasSynthesizedPrompt } from "../../core/simple/synthesized-prompt.ts";
import type { TurnBoundaryHook } from "../../core/simple/turn-types.ts";
import type { ElwoodWarningEvent, Unsubscribe } from "../../core/types.ts";
import {
  backstopInputConfirmMs,
  backstopInputUnconfirmedWarning,
} from "../../core/warnings/backstop-input.ts";
import { backstopInputDroppedForTests } from "./backstop-input-seam.ts";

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
  readonly emitWarnings: (warnings: readonly ElwoodWarningEvent[]) => void;
};

const dropWrite = () => undefined;

/** From one released paste's first Enter: warn unless a hook confirms it in time. */
function warnUnlessConfirmed(
  payload: string,
  session: BackstopInputSession,
  hooks: BackstopInputHooks,
  options: BackstopInputOptions,
): void {
  const closing = session.closing.signal;
  if (closing.aborted) return;
  // Read at the Enter, not when the guard is built: the guard is built in the session's base
  // constructor, before the adapter registers its reader on the session.
  const echoes = acceptanceSignalForSession(session);
  // After another submission's prompt, a Stop can be that turn's rather than this paste's.
  let otherSubmission = false;
  const end = () => {
    clearTimeout(timer);
    stopHooks();
    closing.removeEventListener("abort", end);
  };
  const stopHooks = hooks.on("hook", (hook) => {
    const name = hook.hook_event_name;
    if (name === "Stop" ? !otherSubmission : echoes(hook, payload)) end();
    else if (name === "UserPromptSubmit" && !hasSynthesizedPrompt(hook)) otherSubmission = true;
  });
  const timer = setTimeout(() => {
    end();
    runContained(() =>
      options.emitWarnings([
        backstopInputUnconfirmedWarning(session.elwoodSessionId, options.agent),
      ]),
    );
  }, backstopInputConfirmMs);
  timer.unref();
  closing.addEventListener("abort", end, { once: true });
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
  // The last paste written while the release owned the screen, until its first Enter.
  let releasedPaste: string | undefined;
  return {
    ...guard,
    observePaste: (payload, empty) => {
      const observe = guard.observePaste?.(payload, empty);
      releasedPaste = options.releaseOwnsFrame() ? payload : undefined;
      if (releasedPaste === undefined || !backstopInputDroppedForTests()) return observe;
      return (data) => observe?.(data, dropWrite);
    },
    beforeEnter: () => {
      guard.beforeEnter?.();
      if (releasedPaste !== undefined) warnUnlessConfirmed(releasedPaste, session, hooks, options);
      releasedPaste = undefined;
    },
  };
}
