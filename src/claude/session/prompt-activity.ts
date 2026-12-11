/** Associate Claude's authenticated submit with the shared API ledger (C-API-71). */
import type { activityFromClaudeHook, ElwoodActivityEvent } from "../../core/activity/index.ts";
import {
  claudeApiUserActivity,
  claudeHarnessUserActivity,
} from "../../core/activity/prompt-presentation.ts";
import type { HookObservation } from "../../core/hook-observation.ts";
import { outsideStopInput, withStopInput } from "../../core/stop-input.ts";
import type { PromptSubmissions } from "../../runtime/session/prompt-submissions/index.ts";
import type { ClaudeHookEvent, ClaudeHookEventFor } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import { deferredStopClosures } from "../questions/stop-closure.ts";
import type { ClaudeTranscriptWatcher } from "../transcript/index.ts";
import type { FinishTaskPromptHook } from "../transcript/task-prompt-origins.ts";

/** Observe native submits and enrich a visible message only when the API send matches. */
export function associateClaudePrompt(
  ledger: PromptSubmissions | undefined,
  event: ClaudeHookEventFor<"UserPromptSubmit">,
  displayed: ReturnType<typeof activityFromClaudeHook>,
  visible: boolean,
  queuedOriginTurnId: string | undefined,
): ElwoodActivityEvent {
  const body = displayed.kind === "user_message" ? displayed.text : undefined;
  const turnId = displayed.turnId ?? "";
  const prompt = ledger?.observeNativeSubmit({
    turnId,
    nativePrompt: body === undefined ? undefined : event.prompt,
    displayedNativeText: body,
    replayed: !visible,
  });
  // An idle paint can end the active turn before Claude re-screens queued guidance.
  if (
    ledger !== undefined &&
    queuedOriginTurnId !== undefined &&
    (ledger.activeNativeTurnId ?? ledger.pendingGuidanceTurnId) === queuedOriginTurnId
  )
    ledger.transferGuidanceTurn(queuedOriginTurnId, turnId);
  return prompt ? claudeApiUserActivity(displayed.elwoodSessionId, event, prompt) : displayed;
}

/** Claude may reuse an ending ID while its authenticated Stop callbacks are still running. */
export function claudePromptStopBoundary(ledger: PromptSubmissions | undefined) {
  if (ledger === undefined) return undefined;
  const stoppingTurns = new Set<{ readonly turnId: string | undefined }>();
  ledger.bindGuidanceTurnEligibility((turnId) => {
    for (const stop of stoppingTurns) {
      if (stop.turnId === turnId) return false;
    }
    return true;
  });
  return (turnId: string | undefined): (() => void) => {
    const stopping = { turnId: turnId ?? ledger.activeNativeTurnId };
    stoppingTurns.add(stopping);
    return () => {
      stoppingTurns.delete(stopping);
    };
  };
}

/** Keep writes during an authenticated Stop from using its ending turn as guidance evidence. */
export async function withClaudeStopBoundary<T>(
  event: ClaudeHookEvent,
  session: {
    readonly elwoodSessionId: string;
    readonly suspendGuidanceTurn?: ((turnId: string | undefined) => () => void) | undefined;
  },
  dispatch: () => Promise<T>,
): Promise<T> {
  const resume =
    event.hook_event_name === "Stop"
      ? session.suspendGuidanceTurn?.(claudePromptId(event["prompt_id"]))
      : undefined;
  try {
    return await withStopInput({ hookName: event.hook_event_name, session }, dispatch);
  } finally {
    resume?.();
  }
}

type UnassociatedPrompt = Extract<ElwoodActivityEvent, { readonly kind: "user_message" }> & {
  readonly turnId: string;
  readonly promptProvenance?: never;
};

function canDeferTaskPrompt(activity: ElwoodActivityEvent): activity is UnassociatedPrompt {
  return (
    activity.kind === "user_message" &&
    activity.turnId !== undefined &&
    activity.promptProvenance === undefined
  );
}

/**
 * Publishes an ordinary message immediately and returns undefined, or returns a callback.
 * The caller runs that callback after replying to the hook and passes its blocked outcome.
 * Only an unblocked reply can begin the transcript confirmation wait.
 */
export function publishClaudeHookActivity(
  event: ClaudeHookEvent,
  activity: ElwoodActivityEvent,
  watcher: Pick<ClaudeTranscriptWatcher, "deferTaskPrompt">,
  publish: (message: ElwoodActivityEvent) => void,
): FinishTaskPromptHook | undefined {
  const path = event.transcript_path;
  if (
    event.hook_event_name !== "UserPromptSubmit" ||
    path === undefined ||
    !canDeferTaskPrompt(activity)
  ) {
    publish(activity);
    return undefined;
  }
  const deferred = watcher.deferTaskPrompt(path, activity.turnId, activity.text, (fromHarness) =>
    publish(
      fromHarness
        ? claudeHarnessUserActivity(activity.elwoodSessionId, event, activity.turnId)
        : activity,
    ),
  );
  if (deferred === undefined) publish(activity);
  return deferred;
}

/** A successful Stop's generic closure follows any committed native question result. */
export function publishClaudeStopResult(
  result: ElwoodActivityEvent,
  watcher: Pick<ClaudeTranscriptWatcher, "scan">,
  observation: HookObservation,
  publish: () => void,
): void {
  observation.run("transcript", () =>
    watcher.scan((pass) => {
      deferredStopClosures.set(result, (close) => {
        function resume() {
          let more = false;
          observation.run("transcript", () => {
            more = pass();
          });
          if (more) setImmediate(resume);
          else observation.run("activity", close);
        }
        outsideStopInput(() => setImmediate(resume));
      });
    }),
  );
  try {
    publish();
  } finally {
    deferredStopClosures.delete(result);
  }
}
