/** Exercise a released paste and its first Enter separately (C-API-77). */
import { vi } from "vitest";
import type { PasteGuard } from "../../src/core/input/index.ts";
import type { TurnBoundaryHook } from "../../src/core/simple/turn-types.ts";
import type { ElwoodCommonEventMap, ElwoodWarningEvent } from "../../src/core/types.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";
import {
  type BackstopInputHooks,
  watchBackstopInput,
} from "../../src/runtime/session/backstop-input.ts";
import { PasteRecoveryRevocation } from "../../src/runtime/session/paste-recovery.ts";
export const prompt = (text: string): TurnBoundaryHook => ({
  hook_event_name: "UserPromptSubmit",
  prompt: text,
});
export const stop: TurnBoundaryHook = { hook_event_name: "Stop" };

/** A guard over `inner` whose release ownership is `owns`, and what it reports and dispatches. */
export function watched(inner: Partial<PasteGuard> = {}, owns = true) {
  const handlers = new Set<(hook: TurnBoundaryHook) => void>();
  const hooks = {
    on: (_event, handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  } satisfies BackstopInputHooks;
  const events = new TypedEmitter<ElwoodCommonEventMap & { hook: TurnBoundaryHook }>();
  const emitWarnings = vi.fn<(warnings: readonly ElwoodWarningEvent[]) => void>();
  const session = { elwoodSessionId: "s-1", closing: new AbortController() };
  const recovery = new PasteRecoveryRevocation(events, session.closing.signal);
  const guard = watchBackstopInput(
    { snapshot: () => "", staged: () => false, ...inner },
    session,
    hooks,
    {
      agent: "codex",
      submissionOrder: recovery,
      releaseOwnsFrame: () => owns,
      emitWarnings,
    },
  );
  const dispatch = vi.fn();
  /** Write "hello" through the guard: its paste, then, separately, its first Enter. */
  const paste = async (payload = "hello") => {
    await guard.observePaste?.(payload, undefined)?.("paste", dispatch);
  };
  const enter = () => guard.beforeEnter?.();
  const send = async (payload?: string) => {
    await paste(payload);
    enter();
  };
  const hook = (event: TurnBoundaryHook) => {
    events.emit("hook", event);
    for (const handler of handlers) handler(event);
  };
  return { guard, session, paste, enter, send, hook, handlers, dispatch, emitWarnings };
}
