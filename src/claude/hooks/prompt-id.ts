/** Compare Claude prompt identities and bound retained IDs (PRD §5.10, §6.5). */
import { claudeIdentifier } from "./identifier.ts";

export { claudeIdentifier, claudeIdentifier as claudePromptId };

/** Older hooks can omit the turn ID. Two identified prompts match only by exact ID. */
export function claudePromptIdsCompatible(left: unknown, right: unknown): boolean {
  const a = claudeIdentifier(left);
  const b = claudeIdentifier(right);
  return a === undefined || b === undefined || a === b;
}

const maxRetainedClaudePromptIdCodeUnits = 1_024;

/** Undefined means an older hook omitted the ID. Null marks an ID too large to retain or match. */
export function boundedClaudePromptId(id: string | undefined): string | undefined | null {
  return id !== undefined && id.length > maxRetainedClaudePromptIdCodeUnits ? null : id;
}

export type QuestionPromptId = ReturnType<typeof boundedClaudePromptId>;

/** Older hooks omit IDs. Where both exist the native prompt IDs must agree. */
export function questionPromptIdsCompatible(a: QuestionPromptId, b: QuestionPromptId): boolean {
  return a !== null && b !== null && (a === undefined || b === undefined || a === b);
}
