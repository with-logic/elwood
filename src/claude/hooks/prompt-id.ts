/** Read a native Claude prompt identity from hook or transcript metadata (PRD §5.4). */
import { claudeIdentifier as claudePromptId } from "./identifier.ts";

export { claudePromptId };

/** Older hooks can omit the turn ID. Two identified prompts match only by exact ID. */
export function claudePromptIdsCompatible(left: unknown, right: unknown): boolean {
  const a = claudePromptId(left);
  const b = claudePromptId(right);
  return a === undefined || b === undefined || a === b;
}
