/** Capture Claude submission and question owners before hook listeners run (PRD §6.5, §5.10). */
import type { HookObservation } from "../../../core/hook-observation.ts";
import type { ClaudeHookEvent } from "../../hooks/index.ts";
import { claudePromptId } from "../../hooks/prompt-id.ts";
import type { ClaudeSessionImpl } from "../instance.ts";
import type { ClaudeStopHistory } from "../stop-history.ts";

export function captureClaudeTurnBoundary(
  event: ClaudeHookEvent,
  stops: ClaudeStopHistory,
  session?: ClaudeSessionImpl,
) {
  const promptId = claudePromptId(event["prompt_id"]);
  const acceptSubmit =
    event.hook_event_name === "UserPromptSubmit" && event["agent_id"] === undefined
      ? stops.captureSubmit(promptId)
      : undefined;
  const staleAtArrival = event.hook_event_name === "Stop" && stops.isEarlier(promptId);
  const staleStop = () => staleAtArrival || stops.isEarlier(promptId);
  const questionTurnEnd = session?.captureQuestionTurnEnd(event, promptId);
  const submissionGenerationUnchanged =
    event.hook_event_name === "Stop"
      ? session?.stopCompletion.captureSubmissionGeneration()
      : undefined;
  let committed = false;
  // A failure is terminal immediately. Stop can still be vetoed by the caller.
  if (event.hook_event_name === "StopFailure") questionTurnEnd?.startClosing();
  return {
    acceptSubmit,
    questionTurnEnd,
    startClosing() {
      committed = submissionGenerationUnchanged?.() !== false;
      if (committed) questionTurnEnd?.startClosing();
    },
    finishStop(arm: () => void, observation: HookObservation) {
      if (!staleStop() && submissionGenerationUnchanged?.() !== false) arm();
      // A newer submission during the scan keeps its readiness and its own questions.
      if (committed) observation.run("activity", () => questionTurnEnd?.finish());
      // A delayed Stop may close its own questions. It cannot consume the new turn's guidance.
      if (staleStop()) return;
      // A close listener can submit new input before the Stop changes readiness.
      const superseded =
        submissionGenerationUnchanged?.() === false || questionTurnEnd?.isCurrent() === false;
      observation.run("lifecycle", () => session?.submitStop(promptId, superseded));
    },
  };
}
