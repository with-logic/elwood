/** Capture Claude's ending submission and its questions before calling host observers (PRD §5.10). */

import type { HookObservation } from "../../core/hook-observation.ts";
import { withStopInput } from "../../core/stop-input.ts";
import type { ClaudeHookEvent } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import { unownedClaudeEndings } from "../hooks/stop-failure.ts";
import type { ClaudeSessionImpl } from "./instance.ts";

export function captureQuestionBoundary(event: ClaudeHookEvent, session?: ClaudeSessionImpl) {
  const stop = event.hook_event_name === "Stop";
  const failure = event.hook_event_name === "StopFailure";
  const promptId = claudePromptId(event["prompt_id"]);
  const ending =
    (stop || failure) && event["agent_id"] === undefined
      ? session?.captureClaudeEnd(promptId, failure)
      : undefined;
  const ownsTurn = () => ending?.current() === true && session?.closing.signal.aborted === false;
  const writeFence = stop ? session?.stopCompletion.captureSubmissionGeneration() : undefined;
  const ownsPromptStop = stop ? () => ownsTurn() && writeFence?.() !== false : undefined;
  const questionTurnEnd = ending ? session?.captureQuestionTurnEnd(event, promptId) : undefined;
  if ((stop || failure) && (event["agent_id"] !== undefined || (session && !ending)))
    unownedClaudeEndings.add(event);
  let committed = false;
  return {
    questionTurnEnd,
    ownsPromptStop,
    finishFailure() {
      if (!ownsTurn()) return;
      ending?.complete();
      questionTurnEnd?.startClosing();
      questionTurnEnd?.finish();
      if (ending?.identified && ownsTurn()) session?.submitEvidence("hook_turn_ended");
    },
    startClosing() {
      ending?.complete();
      committed = ownsPromptStop?.() === true;
      if (committed) questionTurnEnd?.startClosing();
    },
    finishStop(arm: () => void, observation: HookObservation) {
      if (!session || ownsPromptStop?.()) arm();
      // The captured obligations can finish without changing a newer turn's readiness.
      if (committed) observation.run("activity", () => questionTurnEnd?.finish());
      const superseded = !ownsPromptStop?.() || questionTurnEnd?.isCurrent() === false;
      observation.run("lifecycle", () => session?.submitStop(promptId, superseded, ownsTurn));
    },
  };
}

/** Keep guidance and callback input scoped to the ending captured at hook ingress. */
export function withClaudeQuestionBoundary<T>(
  event: ClaudeHookEvent,
  session: ClaudeSessionImpl | undefined,
  record: { readonly elwoodSessionId: string },
  dispatch: (boundary: ReturnType<typeof captureQuestionBoundary>) => Promise<T>,
): Promise<T> {
  const boundary = captureQuestionBoundary(event, session);
  const owns = boundary.ownsPromptStop;
  const resume = owns?.()
    ? session?.suspendGuidanceTurn?.(claudePromptId(event["prompt_id"]), owns)
    : undefined;
  return withStopInput(
    {
      hookName: event.hook_event_name,
      session: session ?? record,
      ...(owns && { ownsPromptStop: owns }),
    },
    () => dispatch(boundary),
  ).finally(resume);
}
