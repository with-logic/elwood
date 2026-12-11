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
import type { ClaudeQuestionPanels } from "./panels.ts";
import { closingFromStop } from "./stop-closure.ts";

/** Each answer key requires the original live request, resolved caller decisions and a uniquely owned panel. */
export async function answerCandidate(
  candidates: ReadonlyMap<string, Candidate>,
  registry: QuestionRegistry,
  panels: ClaudeQuestionPanels,
  request: ElwoodQuestionRequest,
  answers: readonly ValidatedQuestionAnswer[],
  io: QuestionIo,
): Promise<void> {
  const nativeKey = registry.keyFor(request.id);
  const candidate = nativeKey === undefined ? undefined : candidates.get(nativeKey);
  if (!candidate) throw questionAnswerFailed();
  const ownsInput = () =>
    candidate.pendingHooks === 0 &&
    candidate.publishable &&
    !closingFromStop.has(candidate) &&
    candidates.get(candidate.nativeKey) === candidate &&
    registry.get(request.id) === request;
  if (candidate.confirmedByPermission && candidate.inputReadyAtMs === undefined)
    await io.wait(
      (frame) =>
        ownsInput() && candidate.inputReadyAtMs !== undefined && panels.owns(frame, candidate),
    );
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
        (frame) => ownsInput() && matches(frame) && panels.owns(frame, candidate),
        own,
        effect,
      ),
  });
}
