/**
 * Persona enqueue helper shared by adapter start paths.
 * Implements PRD §5.1, §5.5, and C-API-21.
 */

import type { ControlOperationKind } from "./control-queue/traits.ts";
import { startupPersonaInput } from "./input/submission-cancel.ts";
import { observeTurnBoundary } from "./simple/observe-boundary.ts";
import type { TurnSession } from "./simple/turn-types.ts";

type PersonaBoundaryTarget = TurnSession;
const personaBoundariesBySession = new WeakMap<
  object,
  { submitted: Promise<void>; completed: Promise<void> }
>();

/** A pre-ready unchecked prompt needs the persona's physical submission only. */
export function personaInputBoundary(
  session: object,
  kind: ControlOperationKind,
  everReady: boolean,
) {
  if (kind === "raw_message") return personaBoundary(session);
  if (kind === "unchecked_prompt" && !everReady)
    return personaBoundariesBySession.get(session)?.submitted;
  return undefined;
}

/** Ergonomic collection starts after startup persona input has finished or been discarded. */
export function personaBoundary(session: object): Promise<void> | undefined {
  return personaBoundariesBySession.get(session)?.completed;
}

export function queuePersonaMessage<T extends PersonaBoundaryTarget>(
  session: T,
  persona: string | undefined,
  closing: AbortSignal,
): T {
  // The queued persona is a floated submission: the start path returns the
  // session before it dispatches, so its promise has no caller to reject into.
  // The expected rejection is `session_not_running` (the session terminated
  // before its first ready transition) — the PRD specifies the undelivered
  // persona is discarded. Any other rejection (a PTY write failure) has no
  // reporting channel here either and would otherwise surface as an unhandled
  // rejection that terminates the host, so it is contained the same way; the
  // failure remains observable through the session's own status/warning events.
  if (persona !== undefined) {
    const observer = observeTurnBoundary(session, closing);
    // Initial readiness releases submission; only completion and transcript drain release callers.
    const submitted = session.sendMessage(persona, startupPersonaInput).catch(observer.discard);
    const boundary = Promise.all([submitted, observer.promise]).then(() => undefined);
    personaBoundariesBySession.set(session, { submitted, completed: boundary });
    const forget = () => personaBoundariesBySession.delete(session);
    void boundary.then(forget, forget);
  }
  return session;
}
