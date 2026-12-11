/** Drive verified Claude question stages and native review (PRD §5.10, C-QUESTION-03). */
import { bracketedPasteEnd, bracketedPasteStart } from "../../core/input/constants.ts";
import type { QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import { questionAnswerFailed } from "../../core/questions/errors.ts";
import type { ElwoodQuestion, ElwoodQuestionRequest } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import { type BoundClaudeQuestionAnswer, bindClaudeQuestionAnswers } from "./bind-answers.ts";
import { questionLayoutFailed, questionNavigation } from "./navigation.ts";
import { claudeDrawnTextMatcher } from "./rows.ts";
import { parseClaudeQuestionScreen } from "./screen.ts";

const usesCheckboxes = {
  single: false,
  multiple: true,
  none: false,
} satisfies Readonly<Record<ElwoodQuestion["selection"], boolean>>;

/** Requires native question 0 and a complete normalized batch in request order. */
export async function answerClaudeQuestions(
  request: ElwoodQuestionRequest,
  answers: readonly ValidatedQuestionAnswer[],
  io: QuestionIo,
): Promise<void> {
  await driveClaudeQuestions(request, bindClaudeQuestionAnswers(request, answers), io);
}

/** Drives an already bound batch, so a caller can derive what the completion must report. */
export async function driveClaudeQuestions(
  request: ElwoodQuestionRequest,
  bound: readonly BoundClaudeQuestionAnswer[],
  io: QuestionIo,
): Promise<void> {
  const initial = io.frame() ?? (await io.wait(() => true));
  const first = parseClaudeQuestionScreen(initial, request.questions);
  if (first?.kind !== "question" || first.questionIndex !== 0) throw questionLayoutFailed();
  const { hasSubmitTab } = first;
  for (const entry of bound) {
    const index = entry.questionIndex;
    const isLast = index + 1 === request.questions.length;
    // Without a Submit tab, the last question's Enter submits the answer.
    await answerOne(request, entry, io, hasSubmitTab, isLast && !hasSubmitTab);
    if (!isLast) {
      await io.wait((frame) => {
        const screen = parseClaudeQuestionScreen(frame, request.questions);
        return screen?.kind === "question" && screen.questionIndex === index + 1;
      });
    }
  }
  if (hasSubmitTab) await submitReview(request, bound, io);
}
async function answerOne(
  request: ElwoodQuestionRequest,
  bound: BoundClaudeQuestionAnswer,
  io: QuestionIo,
  hasSubmitTab: boolean,
  submits: boolean,
): Promise<void> {
  const { question, questionIndex, answer, otherCursorIndex, targetCursorIndex } = bound;
  const navigation = questionNavigation(request, questionIndex, io, hasSubmitTab);
  // Validation requires text for a `none` question, so only `single` can lack it.
  const matchesDrawn = answer.text === undefined ? undefined : claudeDrawnTextMatcher(answer.text);
  const answerTextIsAbsentOrDrawn = (screen: ReturnType<typeof navigation.read>) =>
    matchesDrawn === undefined ||
    (screen.otherPlaceholderEvidence !== "compact" && matchesDrawn(screen.other));
  if (usesCheckboxes[question.selection]) {
    if (navigation.read().checked[otherCursorIndex]) throw questionAnswerFailed();
    // Claude lists labels in the order they were checked. Only the answer's first box can already
    // be checked; the first pass clears every other box, and the second checks the rest in order.
    const [first] = answer.optionIndexes;
    for (const pass of ["clear", "check"] as const) {
      for (let option = 0; option < question.options.length; option += 1) {
        const selected =
          answer.optionIndexes.includes(option) && (pass === "check" || option === first);
        if (navigation.read().checked[option] === selected) continue;
        await navigation.move(option);
        await io.write(" ", (frame) => navigation.at(frame)?.cursor === option);
        await io.wait((frame) => navigation.at(frame)?.checked[option] === selected);
      }
    }
  }
  if (answer.text !== undefined) {
    const { text } = answer;
    // A user can park the caret at the start of literal placeholder text. Only entry into
    // compact Other proves Claude has restored the caret to the end of any existing draft.
    if (navigation.read().otherPlaceholderEvidence === "compact") throw questionAnswerFailed();
    await navigation.move(otherCursorIndex);
    await io.write(`${bracketedPasteStart}${text}${bracketedPasteEnd}`, (frame) => {
      const screen = navigation.at(frame);
      return screen?.cursor === otherCursorIndex && screen.otherPlaceholderEvidence !== undefined;
    });
    await io.wait((frame) => {
      const pasted = navigation.at(frame);
      return pasted?.cursor === otherCursorIndex && answerTextIsAbsentOrDrawn(pasted);
    });
  }
  await navigation.move(targetCursorIndex);
  await io.write(
    "\r",
    (frame) => {
      const current = navigation.at(frame);
      if (current?.cursor !== targetCursorIndex) return false;
      const matchesBySelection = {
        single: () => answerTextIsAbsentOrDrawn(current),
        multiple: () =>
          current.checked.every(
            (checked, index) => checked === answer.optionIndexes.includes(index),
          ),
        none: () => answerTextIsAbsentOrDrawn(current),
      } satisfies Readonly<Record<ElwoodQuestion["selection"], () => boolean>>;
      return matchesBySelection[question.selection]();
    },
    undefined,
    submits ? "submits" : undefined,
  );
}
async function submitReview(
  request: ElwoodQuestionRequest,
  answers: readonly BoundClaudeQuestionAnswer[],
  io: QuestionIo,
): Promise<void> {
  const reviewFrame = await io.wait(
    (frame) => parseClaudeQuestionScreen(frame, request.questions)?.kind === "review",
  );
  const showsAnswers = claudeDrawnTextMatcher(
    answers.map(({ question, nativeValue }) => `● ${question.prompt} → ${nativeValue}`).join("\n"),
  );
  const matchingReview = (frame: QuestionFrame) => {
    const screen = parseClaudeQuestionScreen(frame, request.questions);
    return screen?.kind === "review" && showsAnswers(screen.summary) ? screen : undefined;
  };
  if (!matchingReview(reviewFrame)) throw questionAnswerFailed();
  await io.write("\r", (frame) => matchingReview(frame)?.cursor === 0, undefined, "submits");
}
