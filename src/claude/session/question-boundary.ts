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
  const logicalGenerationUnchanged =
    event.hook_event_name === "Stop" && event["agent_id"] === undefined
      ? session?.captureLogicalSubmission()
      : undefined;
  const submissionIsCurrent = () =>
    submissionGenerationUnchanged?.() !== false && logicalGenerationUnchanged?.() !== false;

  const questionTurnIsCurrent = () => questionTurnEnd?.isCurrent() === true;
  const isCurrent = () => submissionIsCurrent() && questionTurnIsCurrent();
  const shouldHoldQuestionStop =
    event.hook_event_name === "Stop" && questionTurnEnd?.hasCandidates && isCurrent();
  const release = shouldHoldQuestionStop ? session?.holdQuestionStop(isCurrent) : undefined;
  let committed = false;
  let completionStarted = false;
  let unmarkClosing: (() => void) | undefined;
  const releaseBoundary = () => {
    unmarkClosing?.();
    release?.();
  };
  // A failure is terminal immediately. Stop can still be vetoed by the caller.
  if (event.hook_event_name === "StopFailure") questionTurnEnd?.startClosing();
  return {
    questionTurnEnd,
    ownsStop: () => questionTurnEnd?.namesCurrentTurn === true && isCurrent(),
    finishCallback() {
      if (!completionStarted) releaseBoundary();
    },
    completeStop(complete: () => void) {
      complete();
      completionStarted = true;
    },
    startClosing() {
      committed = submissionIsCurrent();
      if (committed) unmarkClosing = questionTurnEnd?.startClosing();
    },
    finishStop(arm: () => void, observation: HookObservation) {
      try {
        if (logicalGenerationUnchanged?.() === false) return;
        if (submissionIsCurrent()) arm();
        // A newer submission during the scan keeps its readiness and its own questions.
        if (committed) observation.run("activity", () => questionTurnEnd?.finish());
        // A close listener can submit new input before the Stop changes readiness.
        const superseded = !submissionIsCurrent() || questionTurnEnd?.isCurrent() === false;
        observation.run("lifecycle", () => session?.submitStop(promptId, superseded));
      } finally {
        releaseBoundary();
      }
    },
  };
}
