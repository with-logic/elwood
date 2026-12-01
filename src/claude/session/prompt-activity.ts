/** Associate Claude's authenticated submit with the shared API ledger (C-API-71). */
import type { activityFromClaudeHook, ElwoodActivityEvent } from "../../core/activity/index.ts";
import { claudeApiUserActivity } from "../../core/activity/prompt-presentation.ts";
import { withStopInput } from "../../core/stop-input.ts";
import type { PromptSubmissions } from "../../runtime/session/prompt-submissions/index.ts";
import type { ClaudeHookEvent, ClaudeHookEventFor } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";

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
  if (queuedOriginTurnId !== undefined)
    ledger?.continueQueuedTurn({ originTurnId: queuedOriginTurnId, replayTurnId: turnId });
  return prompt ? claudeApiUserActivity(displayed.elwoodSessionId, event, prompt) : displayed;
}

/** Keep writes during an authenticated Stop from using its ending turn as guidance evidence. */
export async function withClaudeStopBoundary<T>(
  event: ClaudeHookEvent,
  session: {
    readonly elwoodSessionId: string;
    readonly promptSubmissions?: PromptSubmissions | undefined;
  },
  dispatch: () => Promise<T>,
): Promise<T> {
  const resume =
    event.hook_event_name === "Stop"
      ? session.promptSubmissions?.pauseGuidanceForStop(claudePromptId(event["prompt_id"]))
      : undefined;
  try {
    return await withStopInput({ hookName: event.hook_event_name, session }, dispatch);
  } finally {
    resume?.();
  }
}
