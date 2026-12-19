/** Capture question and main prompt ownership before Claude hook listeners (PRD §§5.10, 6.5). */
import type { HookObservation } from "../../../core/hook-observation.ts";
import type { ClaudeHookEvent } from "../../hooks/index.ts";
import { claudePromptId } from "../../hooks/prompt-id.ts";
import type { ClaudeSessionImpl } from "../instance.ts";

/** Use one submit decision for guidance, resume identity and question status. */
export function capturePromptTurn(
  event: ClaudeHookEvent,
  getSession: () => ClaudeSessionImpl | undefined,
  observation: HookObservation,
) {
  const answer = getSession()?.recordPromptTurnHook(event);
  if (event.hook_event_name !== "UserPromptSubmit") return undefined;
  let settled = false;
  const settle = (blocked: boolean) => {
    settled = true;
    observation.run("lifecycle", () => answer?.(blocked));
    if (blocked) return;
    const session = getSession();
    observation.run("lifecycle", () => session?.rememberClaudeSessionId(event.session_id));
    observation.run("lifecycle", () => session?.confirmQuestionTurnStart(event));
  };
  return {
    settle,
    [Symbol.dispose]() {
      // The bridge fails open when dispatch exits without a decision.
      if (settled) return;
      settle(false);
      observation.report();
    },
  };
}

export function captureQuestionBoundary(event: ClaudeHookEvent, session?: ClaudeSessionImpl) {
  const promptId = claudePromptId(event["prompt_id"]);
  const questionTurnEnd = session?.captureQuestionTurnEnd(event, promptId);
  const mainStop = event.hook_event_name === "Stop" && event["agent_id"] === undefined;
  const earlier = mainStop ? session?.captureEarlierStop(promptId) : undefined;
  const submissionGenerationUnchanged = mainStop
    ? session?.stopCompletion.captureSubmissionGeneration()
    : undefined;
  let committed = false;
  // A failure is terminal immediately. Stop can still be vetoed by the caller.
  if (event.hook_event_name === "StopFailure") questionTurnEnd?.startClosing();
  return {
    mainStop,
    questionTurnEnd,
    startClosing() {
      committed = submissionGenerationUnchanged?.() !== false;
      if (committed) questionTurnEnd?.startClosing();
    },
    finishStop(arm: () => void, observation: HookObservation) {
      if (submissionGenerationUnchanged?.() !== false && !earlier?.()) arm();
      // A newer submission during the scan keeps its readiness and its own questions.
      if (committed) observation.run("activity", () => questionTurnEnd?.finish());
      // A close listener can submit new input before the Stop changes readiness.
      if (earlier?.()) {
        if (submissionGenerationUnchanged?.() !== false)
          observation.run("lifecycle", () => session?.ignoreEarlierStop());
        return;
      }
      const suppressReadiness =
        submissionGenerationUnchanged?.() === false || questionTurnEnd?.isCurrent() === false;
      observation.run("lifecycle", () => session?.submitStop(promptId, suppressReadiness));
    },
  };
}
