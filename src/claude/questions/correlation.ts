/** Correlate opening hooks and ID-less completions with the full ordered question definitions (PRD §5.10). */

import { digestPrompt } from "../../core/input/prompt-digest.ts";
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { claudePromptId, claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { Candidate } from "./candidate.ts";

type NativeQuestion = AskUserQuestionInput["questions"][number];

/** The ordered fields that identify the same question across hook and API representations. */
export function questionIdentity(
  questions: readonly (NativeQuestion | QuestionDefinition)[],
): string {
  return JSON.stringify(
    questions.map((q) => [
      "question" in q ? q.question : q.prompt,
      q.header,
      "question" in q ? Boolean(q.multiSelect) : q.selection === "multiple",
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
    questionIdentity(questions) === questionIdentity(definitions)
  );
}

/** PermissionRequest can mirror PreToolUse with a different hook ID for the same input. */
export function matchesCandidateHook(
  candidate: Candidate,
  questions: AskUserQuestionInput["questions"],
  toolUseId: unknown,
  hookEventName: unknown,
): boolean {
  return (
    matchesNativeQuestions(questions, candidate.questions) &&
    (typeof toolUseId !== "string" ||
      toolUseId === candidate.nativeKey ||
      hookEventName === "PermissionRequest")
  );
}

/** A tool result can corroborate an oversized prompt by its digest, or by an exact tool ID when the result omits the prompt. */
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
