/**
 * The typed event view the real-CLI e2e suite subscribes through (PRD §12): the events both
 * adapters emit, with the payload each one carries. A Codex-only event such as
 * `codex:transcript` is not in it; subscribe to that on a `CodexSessionApi` itself. It has no
 * side effects, so the signal survey's unit tests can import it without the e2e helpers'
 * environment setup.
 */

import type {
  ClaudeHookEvent,
  ClaudeSessionApi,
  CodexHookEvent,
  CodexSessionApi,
  ElwoodCommonEventMap,
  ElwoodDialogEvent,
  Unsubscribe,
} from "../../src/index.ts";

export type E2eSession = ClaudeSessionApi | CodexSessionApi;
export type HookEvent = ClaudeHookEvent | CodexHookEvent;

/** The events both adapters emit that the suite subscribes to, with each adapter's payload. */
export type E2eEvents = Pick<
  ElwoodCommonEventMap,
  "terminal:data" | "status" | "activity" | "warning" | "hookError" | "question" | "delivery"
> & {
  readonly hook: HookEvent;
  readonly dialog: ElwoodDialogEvent<"claude"> | ElwoodDialogEvent<"codex">;
};

/** Subscribes to one event of a session of either CLI. */
export type E2eEventSource = {
  on<E extends keyof E2eEvents>(event: E, handler: (event: E2eEvents[E]) => void): Unsubscribe;
};

/**
 * Both session APIs expose `on` as a generic method over their own event map; a union of two
 * generic signatures is not callable, so the suite subscribes through this per-event view. It is
 * the only place the e2e suite widens a session type.
 */
export function eventSource(session: E2eSession): E2eEventSource {
  return session as unknown as E2eEventSource;
}
