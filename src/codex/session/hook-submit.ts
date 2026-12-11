/** Match native submit echoes before delivering hooks and associated activity (C-API-70). */
import { recordNativeTurn } from "../../core/simple/submission-context.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";
import type { CodexLiveTurnSession } from "./live-turn.ts";

export function observeHookSubmit(
  session: CodexLiveTurnSession,
  event: CodexHookEventFor<"UserPromptSubmit">,
) {
  recordNativeTurn(session, event.turn_id);
  session.observePromptSubmit(event);
  const submissions = session.promptSubmissions;
  const guidanceTurnId = submissions?.pendingGuidanceTurnId;
  const prompt = submissions?.observeNativeSubmit({
    turnId: event.turn_id,
    nativePrompt: event.prompt,
  });
  if (prompt && guidanceTurnId === event.turn_id) session.confirmGuidanceOwner(event);
  return prompt;
}
