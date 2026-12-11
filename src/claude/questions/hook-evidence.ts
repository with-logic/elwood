/** Correlate transcript results and closing hooks with a single native Claude question (PRD §5.10). */

import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import { claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { Candidate } from "./candidate.ts";
import { matchesNativeQuestions } from "./correlation.ts";
import type { ClaudeQuestionToolIndex } from "./tool-index.ts";

export function claudeToolUseId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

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

/** Match the native tool-use ID, or require one prompt-compatible content match when it is absent. */
export function completedQuestion(
  candidates: ReadonlyMap<string, Candidate>,
  hook: Readonly<Record<string, unknown>>,
  questions: AskUserQuestionInput["questions"],
  toolIndex: ClaudeQuestionToolIndex,
): Candidate | undefined {
  const toolUseId = claudeToolUseId(hook["tool_use_id"]);
  const promptId = hook["prompt_id"];
  if (toolUseId !== undefined) return toolIndex.find(toolUseId, promptId);
  const matches = [...candidates.values()].filter(
    (candidate) =>
      claudePromptIdsCompatible(promptId, candidate.promptId) &&
      matchesNativeQuestions(questions, candidate.questions),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
