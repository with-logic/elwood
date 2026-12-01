/** Publish Claude bridge diagnostics with an isolated Stop scope (PRD §6.4, C-HOOK-04). */
import { activityFromHookError } from "../../core/activity/index.ts";
import { hookObservationBoundary } from "../../core/hook-observation.ts";
import { withStopInputNotification } from "../../core/stop-input.ts";
import type { ClaudeEventMap, HookErrorEvent } from "../../core/types.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import type { SessionRecord } from "../../state/store.ts";
import type { ClaudeSessionImpl } from "./instance.ts";

/** Builds the hook-error handler passed to the Claude hook bridge factory. */
export function buildClaudeHookErrorHandler(
  record: SessionRecord,
  emitter: TypedEmitter<ClaudeEventMap>,
  getSession?: () => ClaudeSessionImpl | undefined,
): (event: Omit<HookErrorEvent, "elwoodSessionId">) => void {
  return (event) =>
    withStopInputNotification(
      { hookName: event.hookEventName, session: getSession?.() ?? record },
      () => {
        const hookError = { elwoodSessionId: record.elwoodSessionId, ...event };
        const observation = hookObservationBoundary(emitter, record.elwoodSessionId, "claude");
        observation.run("hook_error", () => emitter.emit("hookError", hookError));
        observation.run("activity", () =>
          emitter.emit("activity", activityFromHookError("claude", hookError)),
        );
        observation.report();
      },
    );
}
