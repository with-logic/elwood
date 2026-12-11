/** Capture the owning Claude turn before hooks, transcript scans and host callbacks run (PRD §5.3). */
import type { HookObservation } from "../../../core/hook-observation.ts";
import { renderReceivedPty } from "../../../terminal/cursor.ts";
import type { ClaudeHookEvent } from "../../hooks/index.ts";
import { claudePromptId } from "../../hooks/prompt-id.ts";
import type { ClaudeSessionImpl } from "../instance.ts";

export function captureClaudeTurnEndBoundary(
  event: ClaudeHookEvent,
  session: ClaudeSessionImpl | undefined,
) {
  if (
    (event.hook_event_name !== "Stop" && event.hook_event_name !== "StopFailure") ||
    event["agent_id"] !== undefined
  )
    return undefined;
  const promptId = claudePromptId(event["prompt_id"]);
  const questionTurnEnd = session?.captureQuestionTurnEnd(event, promptId);
  const admitted = session?.canAcceptClaudeEnd(promptId) !== false;
  const current = session?.stopCompletion.captureSubmissionGeneration();
  const sameNativeTurn = session?.nativeTurns.captureEndOwner(promptId);
  const renderReceived = () => session && renderReceivedPty(session.terminal);
  const unchanged = () => current?.() ?? true;
  const wasReadyAtBoundary = session?.status === "ready";
  const ownsNative = () => admitted && sameNativeTurn?.() !== false;
  const endState = () => {
    // A question close listener may submit new input or open a replacement.
    const sameSubmission = unchanged();
    const questionsPending = questionTurnEnd?.isCurrent() === false;
    const submissionSuperseded = !sameSubmission || questionsPending;
    if (!ownsNative() || (!submissionSuperseded && session?.canAcceptClaudeEnd(promptId) === false))
      return undefined;
    if (sameSubmission && questionsPending) session?.nativeTurns.noteEndWithOpenQuestions(promptId);
    return { submissionSuperseded, wasReadyAtBoundary };
  };
  let committed = false;
  if (event.hook_event_name === "StopFailure") questionTurnEnd?.startClosing();
  return {
    questionTurnEnd,
    startClosingQuestions() {
      committed = unchanged();
      if (committed) questionTurnEnd?.startClosing();
      return questionTurnEnd?.hasCandidates === true;
    },
    renderReceived,
    finishStop(arm: () => void, observation: HookObservation) {
      if (unchanged() && ownsNative() && session?.canAcceptClaudeEnd(promptId) !== false) arm();
      if (committed) observation.run("activity", () => questionTurnEnd?.finish());
      const state = endState();
      if (state) observation.run("lifecycle", () => session?.submitStop(promptId, state));
    },
    async afterFailure(observation: HookObservation) {
      await renderReceived();
      if (endState()?.submissionSuperseded === false)
        observation.run("lifecycle", () => session?.submitStopFailure(promptId));
    },
  };
}
