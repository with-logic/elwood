/** Capture questions before Stop and StopFailure listeners. Stop also captures its submission (PRD §5.10). */
import type { HookObservation } from "../../core/hook-observation.ts";
import type { ClaudeHookEvent } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import { unownedClaudeEndings } from "../hooks/stop-failure.ts";
import type { ClaudeSessionImpl } from "./instance.ts";

export function captureQuestionBoundary(event: ClaudeHookEvent, session?: ClaudeSessionImpl) {
  const promptId = claudePromptId(event["prompt_id"]);
  const main = event["agent_id"] === undefined;
  const stop = main && event.hook_event_name === "Stop";
  const failure = main && event.hook_event_name === "StopFailure";
  const pendingRaw = session?.submissionLedger.pendingRawStart !== undefined;
  // A predecessor's failure can settle its collector while the pending successor holds readiness.
  const unnamedFailure = failure && pendingRaw && !session?.rawStarts.namesOpenTurn(promptId);
  const ambiguous =
    unnamedFailure || ((stop || failure) && session?.rawStarts.ambiguousEnd(promptId));
  if (ambiguous || (stop && pendingRaw)) unownedClaudeEndings.add(event);
  const questionTurnEnd = ambiguous ? undefined : session?.captureQuestionTurnEnd(event, promptId);
  const rawStartUnchanged = session?.rawStarts.captureAcceptedRawStart();
  const generation = stop ? session?.stopCompletion.captureSubmissionGeneration() : undefined;
  const current = () => !ambiguous && generation?.() !== false && rawStartUnchanged?.() !== false;
  let committed = false;
  // An unambiguous failure is terminal immediately. Stop can still be vetoed by the caller.
  if (failure && !ambiguous) {
    session?.rawStarts.end(promptId);
    questionTurnEnd?.startClosing();
  }
  return {
    questionTurnEnd,
    startClosing() {
      committed = current();
      if (committed) questionTurnEnd?.startClosing();
    },
    finishStop(arm: () => void, observation: HookObservation) {
      if (ambiguous) return;
      const publish = () => {
        if (rawStartUnchanged?.() === false) return;
        const superseded = !current() || questionTurnEnd?.isCurrent() === false;
        observation.run("lifecycle", () => session?.submitStop(promptId, superseded));
      };
      const held = session?.rawStarts.deferEnd(() => {
        if (!current()) return;
        arm();
        publish();
      });
      if (current()) {
        session?.rawStarts.end(promptId);
        if (!held) arm();
      }
      if (committed) observation.run("activity", () => questionTurnEnd?.finish());
      if (!held) publish();
    },
  };
}
