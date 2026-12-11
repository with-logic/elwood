/** Correlate transcript results and closing hooks with a single native Claude question (PRD §5.10). */

import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import { isBlock } from "../hooks/dispatch.ts";
import { claudeIdentifier } from "../hooks/identifier.ts";
import { claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { Candidate } from "./candidate.ts";
import { matchesNativeQuestions } from "./correlation.ts";
import type { ClaudeQuestionToolIndex } from "./tool-index.ts";

// Every summary for a transcript record shares its original content array.
const failedResultIds = new WeakMap<unknown[], ReadonlySet<string>>();

/** Dismissing Claude's picker can write only a failed tool result to its transcript. */
function isFailedTranscriptToolResult(raw: unknown, toolUseId: string): boolean {
  const content = record(record(raw)["message"])["content"];
  if (!Array.isArray(content)) return false;
  const cached = failedResultIds.get(content);
  if (cached) return cached.has(toolUseId);
  const ids = new Set<string>();
  for (const item of content) {
    const block = record(item);
    if (block["type"] !== "tool_result" || block["is_error"] !== true) continue;
    const id = claudeIdentifier(block["tool_use_id"]);
    if (id !== undefined) ids.add(id);
  }
  failedResultIds.set(content, ids);
  return ids.has(toolUseId);
}

/** Match the native tool-use ID, or require one prompt-compatible content match when it is absent. */
export function completedQuestion(
  candidates: ReadonlyMap<string, Candidate>,
  hook: Readonly<Record<string, unknown>>,
  questions: AskUserQuestionInput["questions"],
  toolIndex: ClaudeQuestionToolIndex,
): Candidate | undefined {
  const toolUseId = claudeIdentifier(hook["tool_use_id"]);
  const promptId = hook["prompt_id"];
  if (toolUseId !== undefined) return toolIndex.find(toolUseId, promptId, questions);
  const matches = [...candidates.values()].filter(
    (candidate) =>
      claudePromptIdsCompatible(promptId, candidate.promptId) &&
      matchesNativeQuestions(questions, candidate.questions),
  );
  if (matches.length !== 1) return undefined;
  const match = matches[0]!;
  return match.toolUseId === undefined
    ? match
    : toolIndex.find(match.toolUseId, promptId, questions);
}

/** Return the owner of a failed transcript result when its tool ID, turn and known path agree. The caller closes it. */
export function dismissedQuestion(index: ClaudeQuestionToolIndex, event: ElwoodActivityEvent) {
  if (event.source !== "transcript" || event.kind !== "tool_result" || !event.toolUseId)
    return undefined;
  const candidate = index.find(event.toolUseId, event.turnId);
  if (!candidate || (candidate.transcriptPath && candidate.transcriptPath !== event.transcriptPath))
    return undefined;
  return isFailedTranscriptToolResult(event.raw, event.toolUseId) ? candidate : undefined;
}

export function isUnblockedStopResult(event: ElwoodActivityEvent): boolean {
  return (
    event.source === "hook" &&
    event.kind === "hook_result" &&
    event.hookEventName === "Stop" &&
    !isBlock(record(event.raw)["result"])
  );
}
