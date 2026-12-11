/** Guard a Claude question answer against native closure and repaint (PRD §5.10, C-QUESTION-03). */
import type { QuestionIo } from "../../core/questions/adapter.ts";
import { questionAnswerFailed } from "../../core/questions/errors.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { ElwoodQuestionRequest } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import { claudeExpectedAnswers } from "./acceptance.ts";
import { driveClaudeQuestions } from "./answer.ts";
import { bindClaudeQuestionAnswers } from "./bind-answers.ts";
import type { Candidate } from "./candidate.ts";
import { waitForClaudeQuestionInput } from "./input-grace.ts";

import { hasCompetingPanelOwner } from "./panels.ts";

/** Each answer key requires the original live request, resolved caller decisions and a uniquely owned panel. */
export async function answerCandidate(
  candidates: ReadonlyMap<string, Candidate>,
  registry: QuestionRegistry,
  request: ElwoodQuestionRequest,
  answers: readonly ValidatedQuestionAnswer[],
  io: QuestionIo,
): Promise<void> {
  const key = registry.keyFor(request.id);
  const candidate = key === undefined ? undefined : candidates.get(key);
  if (!candidate) throw questionAnswerFailed();
  const ownsInput = () =>
    candidate.pendingHooks === 0 &&
    candidate.publishable &&
    candidates.get(candidate.nativeKey) === candidate &&
    registry.get(request.id) === request;
  if (!ownsInput()) throw questionAnswerFailed();
  if (candidate.confirmedByPermission && candidate.inputReadyAtMs === undefined) {
    await io.wait(() => candidate.inputReadyAtMs !== undefined);
  }
  if (candidate.inputReadyAtMs === undefined) throw questionAnswerFailed();
  await waitForClaudeQuestionInput(candidate.inputReadyAtMs, io.signal);
  if (!ownsInput()) throw questionAnswerFailed();
  const bound = bindClaudeQuestionAnswers(request, answers);
  const expected = claudeExpectedAnswers(bound);
  // Elwood owns the questionnaire from its first guarded write.
  const own = () => {
    candidate.expectedAnswers = expected;
  };
  return driveClaudeQuestions(request, bound, {
    ...io,
    write: (input, matches, _, effect) =>
      io.write(
        input,
        (frame) =>
          ownsInput() && matches(frame) && !hasCompetingPanelOwner(frame, candidate, candidates),
        own,
        effect,
      ),
  });
}
