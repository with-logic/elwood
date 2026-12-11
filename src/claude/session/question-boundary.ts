/** Capture questions before Stop and StopFailure listeners. Stop also captures its submission (PRD §5.10). */
import type { HookObservation } from "../../core/hook-observation.ts";
import type { ClaudeHookEvent } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import type { ClaudeSessionImpl } from "./instance.ts";

export function captureQuestionBoundary(event: ClaudeHookEvent, session?: ClaudeSessionImpl) {
  const promptId = claudePromptId(event["prompt_id"]);
  const questionTurnEnd = session?.captureQuestionTurnEnd(event, promptId);
  const submissionGenerationUnchanged =
    event.hook_event_name === "Stop"
      ? session?.stopCompletion.captureSubmissionGeneration()
      : undefined;
  let committed = false;
  // A failure is terminal immediately. Stop can still be vetoed by the caller.
  if (event.hook_event_name === "StopFailure") questionTurnEnd?.startClosing();
  return {
    questionTurnEnd,
    startClosing() {
      committed = submissionGenerationUnchanged?.() !== false;
      if (committed) questionTurnEnd?.startClosing();
    },
    finishStop(arm: () => void, observation: HookObservation, acceptsPermissionStop: boolean) {
      if (acceptsPermissionStop && submissionGenerationUnchanged?.() !== false) arm();
      // A newer submission during the scan keeps its readiness and its own questions.
      if (committed) observation.run("activity", () => questionTurnEnd?.finish());
      // A close listener can submit new input before the Stop changes readiness.
      const superseded =
        !acceptsPermissionStop ||
        submissionGenerationUnchanged?.() === false ||
        questionTurnEnd?.isCurrent() === false;
      observation.run("lifecycle", () => session?.submitStop(promptId, superseded));
    },
  };
}
