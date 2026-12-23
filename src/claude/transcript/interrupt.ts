/** Main transcript records that show a Claude turn's output, or its end without a Stop (PRD §5.3). */
import { isRecord } from "../../core/predicates.ts";
import { summarizeClaudeRecord } from "./summary.ts";

/**
 * Claude's harness writes one or both of these user rows for an Escape: a non-meta one whose
 * content is a list, which its other rows never have, and a tool result the stop cut short.
 * Not every list row names the message it interrupted.
 */
export function isClaudeInterruptRecord(item: unknown): boolean {
  const isMainUserRecord =
    isRecord(item) && item["type"] === "user" && item["isSidechain"] !== true;
  if (!isMainUserRecord) return false;
  const message = item["message"];
  const isHarnessList =
    item["rowSource"] === "harness" &&
    item["isMeta"] !== true &&
    isRecord(message) &&
    Array.isArray(message["content"]);
  return item["cutByPersonsStop"] === true || isHarnessList;
}

/** What a main record says about its turn: Claude answered or used a tool, or the turn ended. */
export function classifyClaudeTurnRecord(item: unknown): "output" | "end" | undefined {
  if (isClaudeInterruptRecord(item)) return "end";
  if (!isRecord(item) || item["type"] !== "assistant" || item["isSidechain"] === true)
    return undefined;
  if (item["isApiErrorMessage"] === true) return "end";
  const content = isRecord(item["message"]) ? item["message"]["content"] : undefined;
  // Summarizing a tool call copies its whole input, so look for one first.
  const isToolCall =
    Array.isArray(content) &&
    content.some((block) => isRecord(block) && block["type"] === "tool_use");
  if (isToolCall) return "output";
  const isReply = summarizeClaudeRecord(item).some(({ kind }) => kind === "assistant_message");
  return isReply ? "output" : undefined;
}
