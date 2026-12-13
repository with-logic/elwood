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

/** An unchecked prompt waits for the persona’s physical submission, including in a ready listener. */
export function personaInputBoundary(session: object, kind: ControlOperationKind) {
  if (kind === "raw_message") return personaBoundary(session);
  if (kind === "unchecked_prompt") return personaBoundariesBySession.get(session)?.submitted;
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
  // Ordinary persona completion observers discard failed or closed turns. Keep the native
  // submission result separately so an unchecked caller waiting for the first paste sees its error.
  if (persona !== undefined) {
    const observer = observeTurnBoundary(session, closing);
    // Initial readiness releases submission; only completion and transcript drain release callers.
    const submitted = session.sendMessage(persona, startupPersonaInput);
    const boundary = Promise.all([submitted.catch(observer.discard), observer.promise]).then(
      () => undefined,
    );
    personaBoundariesBySession.set(session, { submitted, completed: boundary });
    const forget = () => personaBoundariesBySession.delete(session);
    void boundary.then(forget, forget);
  }
  return session;
}
