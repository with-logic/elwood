/** Correlate transcript results and closing hooks with a single native Claude question (PRD §5.10). */

import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { Candidate } from "./candidate.ts";
import { matchesNativeQuestions } from "./correlation.ts";

/** Dismissing Claude's picker can write only a failed tool result to its transcript. */
export function dismissedQuestionKey(event: ElwoodActivityEvent): string | undefined {
  if (event.source !== "transcript" || event.kind !== "tool_result") return undefined;
  const content = record(record(event.raw)["message"])["content"];
  if (!Array.isArray(content)) return undefined;
  return content.some((item) => {
    const block = record(item);
    return (
      block["type"] === "tool_result" &&
      block["tool_use_id"] === event.toolUseId &&
      block["is_error"] === true
    );
  })
    ? event.toolUseId
    : undefined;
}

/** The native result names its tool call; only an ID-less result falls back to unique content. */
export function completedQuestion(
  candidates: ReadonlyMap<string, Candidate>,
  hook: Readonly<Record<string, unknown>>,
  questions: AskUserQuestionInput["questions"],
): Candidate | undefined {
  const id = hook["tool_use_id"];
  if (typeof id === "string") return candidates.get(id);
  const matches = [...candidates.values()].filter((candidate) =>
    matchesNativeQuestions(questions, candidate.questions),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
