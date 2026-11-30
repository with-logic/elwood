/** Associate Claude's authenticated submit with the shared API ledger (C-API-71). */
import type { activityFromClaudeHook, ElwoodActivityEvent } from "../../core/activity/index.ts";
import { claudeApiUserActivity } from "../../core/activity/prompt-presentation.ts";
import type { PromptSubmissions } from "../../runtime/session/prompt-submissions.ts";
import type { ClaudeHookEventFor } from "../hooks/index.ts";

/** Observe native submits and enrich a visible message only when the API send matches. */
export function associateClaudePrompt(
  ledger: PromptSubmissions | undefined,
  event: ClaudeHookEventFor<"UserPromptSubmit">,
  displayed: ReturnType<typeof activityFromClaudeHook>,
  visible: boolean,
): ElwoodActivityEvent {
  const body = displayed.kind === "user_message" ? displayed.text : undefined;
  const prompt = ledger?.observeNativeSubmit({
    turnId: displayed.turnId ?? "",
    nativePrompt: body === undefined ? undefined : event.prompt,
    displayedNativeText: body,
    replayed: !visible,
  });
  return prompt ? claudeApiUserActivity(displayed.elwoodSessionId, event, prompt) : displayed;
}
