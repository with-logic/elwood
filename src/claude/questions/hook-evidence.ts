/** Correlate transcript results and closing hooks with a single native Claude question (PRD §5.10). */

import { record } from "../../core/activity/meta.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { Candidate } from "./candidate.ts";
import { matchesQuestionCandidate } from "./correlation.ts";
import type { ClaudeQuestionToolIndex } from "./tool-index.ts";

export function claudeToolUseId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

// Every summary for a transcript record shares its original content array.
const failedResultIds = new WeakMap<unknown[], ReadonlySet<string>>();

/** Dismissing Claude's picker can write only a failed tool result to its transcript. */
export function isFailedTranscriptToolResult(raw: unknown, toolUseId: string): boolean {
  const content = record(record(raw)["message"])["content"];
  if (!Array.isArray(content)) return false;
  const cached = failedResultIds.get(content);
  if (cached) return cached.has(toolUseId);
  const ids = new Set<string>();
  for (const item of content) {
    const block = record(item);
    if (block["type"] !== "tool_result" || block["is_error"] !== true) continue;
    const id = claudeToolUseId(block["tool_use_id"]);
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
  const toolUseId = claudeToolUseId(hook["tool_use_id"]);
  const promptId = hook["prompt_id"];
  if (toolUseId !== undefined) return toolIndex.find(toolUseId, promptId);
  const matches = [...candidates.values()].filter((candidate) =>
    matchesQuestionCandidate(candidate, promptId, questions),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
