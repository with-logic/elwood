/** Claude's harness-originated main transcript user records that confirm Escape (PRD §5.3). */
import { isRecord } from "../../core/predicates.ts";

export function isClaudeInterruptRecord(item: unknown): boolean {
  const isMainUserRecord =
    isRecord(item) && item["type"] === "user" && item["isSidechain"] !== true;
  if (!isMainUserRecord) return false;
  const toolCutByStop = item["cutByPersonsStop"] === true;
  const harnessInterruptedMessage =
    item["rowSource"] === "harness" &&
    typeof item["interruptedMessageId"] === "string" &&
    item["interruptedMessageId"].length > 0;
  return toolCutByStop || harnessInterruptedMessage;
}
