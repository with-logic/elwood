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
  return {
    questionTurnEnd,
    finishStop(arm: () => void, observation: HookObservation) {
      if (submissionGenerationUnchanged?.() !== false) {
        arm();
        observation.run("activity", () => questionTurnEnd?.finish());
      }
      // A close listener can submit new input before the Stop changes readiness.
      const superseded =
        submissionGenerationUnchanged?.() === false || questionTurnEnd?.isCurrent() === false;
      observation.run("lifecycle", () => session?.submitStop(promptId, superseded));
    },
  };
}
