/** Main transcript records that show a Claude turn's output, or its end without a Stop (PRD §5.3). */
import { isRecord } from "../../core/predicates.ts";
import { summarizeClaudeRecord } from "./summary.ts";

/**
 * Claude's harness writes this row for an Escape. Not every one names the message it interrupted,
 * but its content is always a list, which the harness's other user rows never have.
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

/** What a live record says about its turn: Claude answered or used a tool, or the turn ended. */
export function claudeTurnRecord(item: unknown): "output" | "end" | undefined {
  if (!isRecord(item) || item["isSidechain"] === true) return undefined;
  if (isClaudeInterruptRecord(item) || item["isApiErrorMessage"] === true) return "end";
  const isOutput = summarizeClaudeRecord(item).some(
    ({ kind }) => kind === "assistant_message" || kind === "tool_call",
  );
  return isOutput ? "output" : undefined;
}
