/**
 * Capture the owning Claude turn before hook callbacks (PRD §5.3).
 * Stop prepares the question cutoff, waits for received PTY output, then finishes.
 * StopFailure closes its captured questions at publication and waits internally before committing.
 */
import type { HookObservation } from "../../../core/hook-observation.ts";
import { renderReceivedPty } from "../../../terminal/cursor.ts";
import type { ClaudeHookEvent } from "../../hooks/index.ts";
import { claudePromptId } from "../../hooks/prompt-id.ts";
import type { ClaudeTranscriptWatcher } from "../../transcript/index.ts";
import type { ClaudeSessionImpl } from "../instance.ts";
import { afterCommittedClaudeRecords } from "../prompt-activity.ts";

export function captureClaudeTurnEndBoundary(
  event: ClaudeHookEvent,
  session: ClaudeSessionImpl | undefined,
  watcher: Pick<ClaudeTranscriptWatcher, "scan">,
) {
  if (
    (event.hook_event_name !== "Stop" && event.hook_event_name !== "StopFailure") ||
    event["agent_id"] !== undefined
  )
    return undefined;
  const promptId = claudePromptId(event["prompt_id"]);
  const questionTurnEnd = session?.captureQuestionTurnEnd(event.hook_event_name, promptId);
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
  const reconcile = (observation: HookObservation, finish: () => void) => {
    afterCommittedClaudeRecords(watcher, observation, session?.observesNativeTurns === true, () => {
      observation.report();
      finish();
    })();
  };
  if (event.hook_event_name === "StopFailure") questionTurnEnd?.startClosing();
  return {
    questionTurnEnd,
    prepareStop(arm: () => void, observation: HookObservation) {
      const committed = unchanged();
      if (committed) questionTurnEnd?.startClosing();
      const finish = () => {
        if (committed) observation.run("activity", () => questionTurnEnd?.finish());
        reconcile(observation, () => {
          if (unchanged() && ownsNative() && session?.canAcceptClaudeEnd(promptId) !== false) arm();
          const state = endState();
          if (state) observation.run("lifecycle", () => session?.submitStop(promptId, state));
        });
      };
      // Question results use the EOF preceding hook_result. Native ownership uses the EOF after rendering.
      const finishQuestions = questionTurnEnd?.hasCandidates
        ? afterCommittedClaudeRecords(watcher, observation, true, finish)
        : finish;
      return { renderReceived, finish: finishQuestions };
    },
    async afterFailure(observation: HookObservation) {
      await renderReceived();
      reconcile(observation, () => {
        if (endState()?.submissionSuperseded === false)
          observation.run("lifecycle", () => session?.submitStopFailure(promptId));
      });
    },
  };
}
