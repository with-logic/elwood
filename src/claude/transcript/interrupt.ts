/** Claude's harness-originated main transcript user records that confirm Escape (PRD §5.3). */
import { isRecord } from "../../core/predicates.ts";

export function isClaudeInterruptRecord(item: unknown): boolean {
  return (
    isRecord(item) &&
    item["type"] === "user" &&
    item["isSidechain"] !== true &&
    (item["cutByPersonsStop"] === true ||
      (item["rowSource"] === "harness" &&
        typeof item["interruptedMessageId"] === "string" &&
        item["interruptedMessageId"].length > 0))
  );
}
