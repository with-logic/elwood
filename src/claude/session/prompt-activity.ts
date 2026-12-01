/** Associate Claude's authenticated submit with the shared API ledger (C-API-71). */
import type { activityFromClaudeHook, ElwoodActivityEvent } from "../../core/activity/index.ts";
import {
  claudeApiUserActivity,
  claudeHarnessUserActivity,
} from "../../core/activity/prompt-presentation.ts";
import { withStopInput } from "../../core/stop-input.ts";
import type { PromptSubmissions } from "../../runtime/session/prompt-submissions/index.ts";
import type { ClaudeHookEvent, ClaudeHookEventFor } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import type { ClaudeTranscriptWatcher } from "../transcript/index.ts";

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

/** An unassociated plain native prompt can gain exact transcript authorship. */
export function publishClaudeHookActivity(
  event: ClaudeHookEvent,
  activity: ElwoodActivityEvent,
  watcher: Pick<ClaudeTranscriptWatcher, "deferTaskPrompt">,
  publish: (message: ElwoodActivityEvent) => void,
) {
  const path = event.transcript_path;
  if (
    event.hook_event_name !== "UserPromptSubmit" ||
    path === undefined ||
    activity.kind !== "user_message" ||
    activity.turnId === undefined ||
    activity.promptProvenance !== undefined
  ) {
    publish(activity);
    return undefined;
  }
  const deferred = watcher.deferTaskPrompt(path, activity.turnId, activity.text, (fromHarness) =>
    publish(fromHarness ? claudeHarnessUserActivity(activity.elwoodSessionId, event) : activity),
  );
  if (deferred === undefined) publish(activity);
  return deferred;
}
