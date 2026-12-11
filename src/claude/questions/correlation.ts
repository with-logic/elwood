/**
 * Match Claude question hooks and ID-less completions by their full native definitions (PRD §5.10).
 * Identity requires the complete ordered question list: count, prompt, header,
 * selection mode, and ordered option labels/descriptions. Any mismatch is a
 * different request; matching only a prompt or a subset cannot establish ownership.
 */
import { digestPrompt } from "../../core/input/prompt-digest.ts";
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { claudePromptId, claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { Candidate } from "./candidate.ts";

/** Retired calls retain a digest of these ordered definition fields. */
export function questionIdentity(questions: readonly QuestionDefinition[]): string {
  return JSON.stringify(
    questions.map((q) => [
      q.prompt,
      q.header,
      q.selection === "multiple",
      q.options.map((option) => [option.label, option.description]),
    ]),
  );
}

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

/** A tool result can corroborate an oversized prompt by its digest or, if omitted, an exact tool ID. */
export function matchesResultPrompt(
  candidate: Candidate,
  nativePromptId: unknown,
  exactToolIdMatched: boolean,
): boolean {
  if (candidate.promptId !== null)
    return claudePromptIdsCompatible(nativePromptId, candidate.promptId);
  const turn = claudePromptId(nativePromptId);
  return turn === undefined
    ? exactToolIdMatched
    : digestPrompt(turn) === candidate.oversizedPromptDigest;
}
