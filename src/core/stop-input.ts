/** Internal Stop callback lifetimes for hook dispatch (C-HOOK-04/22); no admission policy. */
import { AsyncLocalStorage } from "node:async_hooks";
import { ElwoodError } from "./errors.ts";
import type { HookErrorEvent } from "./types.ts";

type StopInputSession = { readonly elwoodSessionId: string };
type StopScope = {
  readonly hookName: HookErrorEvent["hookEventName"];
  readonly session: StopInputSession;
  /** Adapter evidence that the turn captured at hook ingress still owns completion. */
  readonly ownsPromptStop?: () => boolean;
};
type StopInput = {
  readonly identity: object;
  closed: boolean;
  ownsPromptStop: StopScope["ownsPromptStop"];
};
const sessionIdentities = new WeakMap<StopInputSession, object>();
const inputContext = new AsyncLocalStorage<StopInput>();

/** Persistent internal work must not inherit a short-lived Stop callback's context. */
export function outsideStopInput<T>(work: () => T): T {
  return inputContext.exit(work);
}

function stopContext(session: StopInputSession, ownsPromptStop?: () => boolean): StopInput {
  const identity = sessionIdentities.get(session) ?? {};
  sessionIdentities.set(session, identity);
  return { identity, closed: false, ownsPromptStop };
}

/** Observers, handlers, and reply diagnostics share a lifetime until dispatch settles. */
export async function withStopInput<T>(
  { hookName, session, ownsPromptStop }: StopScope,
  observeAndRequest: () => Promise<T>,
): Promise<T> {
  if (hookName !== "Stop") return observeAndRequest();
  const context = stopContext(session, ownsPromptStop);
  try {
    return await inputContext.run(context, observeAndRequest);
  } finally {
    context.closed = true;
    // Detached work can retain the scope after dispatch ends.
    context.ownsPromptStop = undefined;
  }
}

/** Malformed recognized Stop diagnostics close at sink return, not socket acknowledgment. */
export function withStopInputNotification<T>({ hookName, session }: StopScope, notify: () => T): T {
  if (hookName !== "Stop") return notify();
  const context = stopContext(session);
  try {
    return inputContext.run(context, notify);
  } finally {
    context.closed = true;
  }
}

/** An opaque token identifies the live instance without retaining its session graph.
 * This is an internal check; dispatch plumbing alone does not enforce public input admission.
 */
function sessionStopInput(session: StopInputSession): StopInput | undefined {
  const context = inputContext.getStore();
  return context?.identity === sessionIdentities.get(session) ? context : undefined;
}

/** A host may await native submit only outside this session's Stop callback. */
export function isInSessionStopInput(session: StopInputSession): boolean {
  return sessionStopInput(session) !== undefined;
}

/** Carry the check through queue dispatch without extending the callback's lifetime. */
export function captureLiveStopInput(session: StopInputSession): (() => boolean) | undefined {
  const context = sessionStopInput(session);
  return context?.ownsPromptStop ? () => context.ownsPromptStop?.() ?? false : undefined;
}

export function assertStopInput(session: StopInputSession): void {
  if (sessionStopInput(session)?.closed)
    throw new ElwoodError("wait_timeout", "The Stop input boundary has already completed.");
}
