/** Correlate transcript results and closing hooks with a single native Claude question (PRD §5.10). */

import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import { claudePromptId, claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { Candidate } from "./candidate.ts";
import { matchesNativeQuestions } from "./correlation.ts";

/** Dismissing Claude's picker can write only a failed tool result to its transcript. */
export function isFailedTranscriptToolResult(event: ElwoodActivityEvent): boolean {
  const content = record(record(event.raw)["message"])["content"];
  if (!Array.isArray(content)) return false;
  return content.some((item) => {
    const block = record(item);
    return (
      block["type"] === "tool_result" &&
      block["tool_use_id"] === event.toolUseId &&
      block["is_error"] === true
    );
  });
}

/** Match the canonical tool ID, using permission identity only before PreToolUse supplies one. */
export function questionForResult(
  candidates: ReadonlyMap<string, Candidate>,
  id: string,
  prompt: unknown,
): Candidate | undefined {
  const matches = [...candidates.values()].filter(
    (c) => (c.preId ?? c.permissionId) === id && claudePromptIdsCompatible(prompt, c.promptId),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function completedQuestion(
  candidates: ReadonlyMap<string, Candidate>,
  hook: Readonly<Record<string, unknown>>,
  questions: AskUserQuestionInput["questions"],
): Candidate | undefined {
  const id = claudePromptId(hook["tool_use_id"]);
  const prompt = hook["prompt_id"];
  if (id !== undefined) return questionForResult(candidates, id, prompt);
  const matches = [...candidates.values()].filter(
    (candidate) =>
      claudePromptIdsCompatible(prompt, candidate.promptId) &&
      matchesNativeQuestions(questions, candidate.questions),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
