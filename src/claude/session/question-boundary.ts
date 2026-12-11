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
  const submissionIsCurrent = () => submissionGenerationUnchanged?.() !== false;
  const questionTurnIsCurrent = () => questionTurnEnd?.isCurrent() === true;
  const isCurrent = () => submissionIsCurrent() && questionTurnIsCurrent();
  const shouldHoldQuestionStop =
    event.hook_event_name === "Stop" && questionTurnEnd?.hasCandidates && isCurrent();
  const release = shouldHoldQuestionStop ? session?.holdQuestionStop(isCurrent) : undefined;
  let committed = false;
  let scanScheduled = false;
  // A failure is terminal immediately. Stop can still be vetoed by the caller.
  if (event.hook_event_name === "StopFailure") questionTurnEnd?.startClosing();
  return {
    questionTurnEnd,
    finishCallback() {
      if (!scanScheduled) release?.();
    },
    completeStop(scan: () => void) {
      scan();
      scanScheduled = true;
    },
    startClosing() {
      committed = submissionGenerationUnchanged?.() !== false;
      if (committed) questionTurnEnd?.startClosing();
    },
    finishStop(arm: () => void, observation: HookObservation) {
      try {
        if (submissionGenerationUnchanged?.() !== false) arm();
        // A newer submission during the scan keeps its readiness and its own questions.
        if (committed) observation.run("activity", () => questionTurnEnd?.finish());
        // A close listener can submit new input before the Stop changes readiness.
        const superseded =
          submissionGenerationUnchanged?.() === false || questionTurnEnd?.isCurrent() === false;
        observation.run("lifecycle", () => session?.submitStop(promptId, superseded));
      } finally {
        release?.();
      }
    },
  };
}
