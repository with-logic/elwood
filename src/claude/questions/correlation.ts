/** Correlate opening hooks and ID-less completions with the full ordered question definitions (PRD §5.10). */
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { claudeIdentifier } from "../hooks/identifier.ts";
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
  candidates: ReadonlyMap<string, Candidate>,
  questions: AskUserQuestionInput["questions"],
  hook: Readonly<Record<string, unknown>>,
): boolean {
  const id = claudeIdentifier(hook["tool_use_id"]);
  const exact = id && candidates.get(id);
  let target = exact && matchesOpeningHook(exact, questions, hook) ? exact : undefined;
  if (!target) {
    for (const candidate of candidates.values()) {
      if (candidate === exact || !matchesOpeningHook(candidate, questions, hook)) continue;
      if (target) return true; // Multiple possible owners. No mirror metadata can be assigned.
      target = candidate;
    }
  }
  if (!target) return false;
  target.promptId ??= claudePromptId(hook["prompt_id"]);
  target.transcriptPath ??= claudeIdentifier(hook["transcript_path"]);
  if (hook["hook_event_name"] === "PermissionRequest") target.sawPermissionRequest = true;
  return true;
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
