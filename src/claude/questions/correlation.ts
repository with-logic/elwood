/** Correlate opening hooks and ID-less completions with the full ordered question definitions (PRD §5.10). */
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { claudePromptId, claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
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

/** PermissionRequest can mirror PreToolUse with a different hook ID for the same input. */
export function matchesCandidateHook(
  candidate:
    | {
        readonly nativeKey: string;
        readonly promptId?: string | undefined;
        readonly questions: readonly QuestionDefinition[];
      }
    | undefined,
  questions: AskUserQuestionInput["questions"],
  toolUseId: unknown,
  hookEventName: unknown,
  promptId?: unknown,
): boolean {
  const matchesCandidateQuestions =
    candidate !== undefined && matchesNativeQuestions(questions, candidate.questions);
  const matchesCandidateIdentity =
    typeof toolUseId !== "string" ||
    toolUseId === candidate?.nativeKey ||
    hookEventName === "PermissionRequest";
  return (
    matchesCandidateQuestions &&
    matchesCandidateIdentity &&
    claudePromptIdsCompatible(promptId, candidate?.promptId)
  );
}

/** A new identified turn can reuse both the tool ID and the question wording. */
export function observeOpeningMirror(
  candidates: Iterable<Candidate>,
  questions: AskUserQuestionInput["questions"],
  hook: Readonly<Record<string, unknown>>,
): boolean {
  const matches = [...candidates].filter((candidate) =>
    matchesOpeningHook(candidate, questions, hook),
  );
  const target =
    matches.find(
      (candidate) =>
        candidate.toolUseId !== undefined && candidate.toolUseId === hook["tool_use_id"],
    ) ?? (matches.length === 1 ? matches[0] : undefined);
  if (target) {
    target.promptId ??= claudePromptId(hook["prompt_id"]);
    target.transcriptPath ??= claudePromptId(hook["transcript_path"]);
    if (hook["hook_event_name"] === "PermissionRequest") target.sawPermissionRequest = true;
  }
  return matches.length > 0;
}

export function matchesOpeningHook(
  candidate: Candidate,
  questions: AskUserQuestionInput["questions"],
  hook: Readonly<Record<string, unknown>>,
): boolean {
  return matchesCandidateHook(
    candidate,
    questions,
    hook["tool_use_id"],
    hook["hook_event_name"],
    hook["prompt_id"],
  );
}
