/** Internal Stop callback lifetimes for hook dispatch (C-HOOK-04/22); no admission policy. */
import { AsyncLocalStorage } from "node:async_hooks";
import { ElwoodError } from "./errors.ts";

type StopInputSession = { readonly elwoodSessionId: string };
export type StopScope = {
  readonly hookName: string;
  readonly session: StopInputSession;
  readonly ownsRenderedInput?: () => boolean;
};
type StopInput = {
  readonly identity: object;
  ownsRenderedInput: StopScope["ownsRenderedInput"];
  closed: boolean;
};
const sessionIdentities = new WeakMap<StopInputSession, object>();
const inputContext = new AsyncLocalStorage<StopInput>();

/** Persistent internal work must not inherit a short-lived Stop callback's context. */
export function outsideStopInput<T>(work: () => T): T {
  return inputContext.exit(work);
}

function stopContext(session: StopInputSession, ownsRenderedInput?: () => boolean): StopInput {
  const identity = sessionIdentities.get(session) ?? {};
  sessionIdentities.set(session, identity);
  return { identity, closed: false, ownsRenderedInput };
}

/** Observers, handlers, and reply diagnostics share a lifetime until dispatch settles. */
export async function withStopInput<T>(
  { hookName, session, ownsRenderedInput }: StopScope,
  observeAndRequest: () => Promise<T>,
): Promise<T> {
  if (hookName !== "Stop") return observeAndRequest();
  const context = stopContext(session, ownsRenderedInput);
  try {
    return await inputContext.run(context, observeAndRequest);
  } finally {
    context.closed = true;
    // Detached callback work may retain this context after the session goes away.
    context.ownsRenderedInput = undefined;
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

/** Queue dispatch runs outside the handler. Check the captured scope again at physical Enter. */
export function captureLiveStopInput(session: StopInputSession): (() => boolean) | undefined {
  const context = sessionStopInput(session);
  return context?.ownsRenderedInput && (() => context.ownsRenderedInput?.() ?? false);
}

export function assertStopInput(session: StopInputSession): void {
  if (sessionStopInput(session)?.closed)
    throw new ElwoodError("wait_timeout", "The Stop input boundary has already completed.");
}
