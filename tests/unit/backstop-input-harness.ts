/** Exercise a released paste and its first Enter separately (C-API-77). */
import { vi } from "vitest";
import type { PasteDispatch, PasteGuard } from "../../src/core/input/paste-guard.ts";
import type { TurnBoundaryHook } from "../../src/core/simple/turn-types.ts";
import type { ElwoodCommonEventMap, ElwoodWarningEvent } from "../../src/core/types.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";
import {
  type BackstopInputHooks,
  type BackstopInputSession,
  watchSessionPastes,
} from "../../src/runtime/session/backstop-input.ts";
import { PasteSubmissionTracker } from "../../src/runtime/session/paste-submission-tracker.ts";
export const prompt = (text: string): TurnBoundaryHook => ({
  hook_event_name: "UserPromptSubmit",
  prompt: text,
});
export const stop: TurnBoundaryHook = { hook_event_name: "Stop" };

/** A guard over `inner` whose release ownership is `owns`, and what it reports and dispatches. */
export function watched(
  inner: Partial<PasteGuard> = {},
  owns = true,
  inputConfirmation?: BackstopInputSession["inputConfirmation"],
  submissionOrder?: BackstopInputSession["submissionOrder"],
) {
  const handlers = new Set<(hook: TurnBoundaryHook) => void>();
  const hooks = {
    on: (_event, handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  } satisfies BackstopInputHooks;
  const events = new TypedEmitter<ElwoodCommonEventMap & { hook: TurnBoundaryHook }>();
  const emitWarnings = vi.fn<(warnings: readonly ElwoodWarningEvent[]) => void>();
  const session = {
    elwoodSessionId: "s-1",
    closing: new AbortController(),
    ...(inputConfirmation && { inputConfirmation }),
    ...(submissionOrder && { submissionOrder }),
  };
  const submissions = new PasteSubmissionTracker(events, session.closing.signal);
  const guard = watchSessionPastes(
    { snapshot: () => "", staged: () => false, ...inner },
    session,
    hooks,
    {
      agent: "codex",
      submissionOrder: submissions,
      releaseOwnsFrame: () => owns,
      emitWarnings,
    },
  );
  const dispatch = vi.fn<() => void>();
  let observe: PasteDispatch | undefined;
  /** Write "hello" through the guard: its paste, then, separately, its first Enter. */
  const paste = async (payload = "hello") => {
    observe = guard.observePaste?.(payload, undefined);
    if (observe) await observe("paste", dispatch);
    else dispatch();
  };
  const enter = () => {
    guard.beforeEnter?.();
    return observe ? observe("\r", dispatch) : dispatch();
  };
  const send = async (payload?: string) => {
    await paste(payload);
    await enter();
  };
  const hook = (event: TurnBoundaryHook) => {
    events.emit("hook", event);
    for (const handler of handlers) handler(event);
  };
  return { guard, session, paste, enter, send, hook, handlers, dispatch, emitWarnings };
}
