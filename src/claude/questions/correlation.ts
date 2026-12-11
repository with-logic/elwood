/**
 * Match ID-less native completion metadata to the active request (PRD §4).
 * Identity requires the complete ordered question list: count, prompt, header,
 * selection mode, and ordered option labels/descriptions. Any mismatch is a
 * different request; matching only a prompt or a subset cannot establish ownership.
 */
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { Candidate } from "./candidate.ts";

export function matchesNativeQuestions(
  questions: AskUserQuestionInput["questions"],
  definitions: readonly QuestionDefinition[],
): boolean {
  return (
    questions.length === definitions.length &&
    questions.every((question, index) => {
      const definition = definitions[index]!;
      return (
        question.question === definition.prompt &&
        question.header === definition.header &&
        Boolean(question.multiSelect) === (definition.selection === "multiple") &&
        question.options.length === definition.options.length &&
        question.options.every((option, optionIndex) => {
          const current = definition.options[optionIndex]!;
          return option.label === current.label && option.description === current.description;
        })
      );
    })
  );
}

/** Both hook binding and ID-less completion require the same prompt and question definitions. */
export function matchesQuestionCandidate(
  candidate: Candidate,
  promptId: unknown,
  questions: AskUserQuestionInput["questions"],
): boolean {
  return (
    claudePromptIdsCompatible(promptId, candidate.promptId) &&
    matchesNativeQuestions(questions, candidate.questions)
  );
}
