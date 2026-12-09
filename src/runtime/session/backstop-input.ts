/**
 * A bracketed paste the initial-readiness backstop's release sends goes to a screen Elwood did
 * not recognize, so only the agent's own hooks confirm it: a `UserPromptSubmit` echoing it, or a
 * `Stop`, after its first Enter. The screen does not, nor does the session log, whose path a new
 * session learns from a hook. With neither within 30 seconds of that Enter, one content-free
 * `backstop_input_unconfirmed` warning for that paste (PRD §5.3, §5.7, C-API-77).
 */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { runContained } from "../../core/contained.ts";
import type { PasteGuard } from "../../core/input/index.ts";
import { acceptanceSignalForSession } from "../../core/simple/acceptance-signal.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import {
  backstopInputConfirmMs,
  backstopInputUnconfirmedWarning,
} from "../../core/warnings/backstop-input.ts";
import { backstopInputDroppedForTests } from "./backstop-input-seam.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";

/** What the watch reads from its session, which is also the key its acceptance reader has. */
export type BackstopInputSession = {
  readonly elwoodSessionId: string;
  readonly closing: { readonly signal: AbortSignal };
  readonly emitWarnings: (warnings: readonly ElwoodWarningEvent[]) => void;
};

export type BackstopInputOptions = {
  readonly agent: ElwoodAgentKind;
  /** From the backstop's release until the CLI shows work or its configured composer. */
  readonly releaseOwnsFrame: () => boolean;
};

const dropWrite = () => undefined;

/** Watch one released paste from just before its first Enter until a hook confirms it. */
function confirmReleasedPaste(
  payload: string,
  session: BackstopInputSession,
  events: Pick<SessionStatusEmitter, "on">,
  agent: ElwoodAgentKind,
): void {
  const closing = session.closing.signal;
  if (closing.aborted) return;
  const accepts = acceptanceSignalForSession(session);
  const end = () => {
    clearTimeout(timer);
    stopHooks();
    closing.removeEventListener("abort", end);
  };
  const stopHooks = events.on("hook", (hook) => {
    if (accepts(hook, payload)) end();
  });
  const timer = setTimeout(() => {
    end();
    runContained(() =>
      session.emitWarnings([backstopInputUnconfirmedWarning(session.elwoodSessionId, agent)]),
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
  events: Pick<SessionStatusEmitter, "on">,
  options: BackstopInputOptions,
): PasteGuard {
  // The last paste written while the release owned the screen, until its first Enter.
  let released: string | undefined;
  return {
    ...guard,
    observePaste: (payload, empty) => {
      const observe = guard.observePaste?.(payload, empty);
      released = options.releaseOwnsFrame() ? payload : undefined;
      if (released === undefined || !backstopInputDroppedForTests()) return observe;
      return (data) => observe?.(data, dropWrite);
    },
    beforeEnter: () => {
      guard.beforeEnter?.();
      if (released !== undefined) confirmReleasedPaste(released, session, events, options.agent);
      released = undefined;
    },
  };
}
