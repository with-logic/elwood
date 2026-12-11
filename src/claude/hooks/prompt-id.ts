/** Read a native Claude prompt identity from hook or transcript metadata (PRD §5.4). */
import { claudeIdentifier as claudePromptId } from "./identifier.ts";

export { claudePromptId };

/** Older hooks can omit the turn ID. Two identified prompts match only by exact ID. */
export function claudePromptIdsCompatible(left: unknown, right: unknown): boolean {
  const a = claudePromptId(left);
  const b = claudePromptId(right);
  return a === undefined || b === undefined || a === b;
}

/** Undefined means an older hook omitted the ID. Null marks an ID too large to retain or match. */
export type QuestionPromptId = string | undefined | null;
export function boundedQuestionPromptId(id: string | undefined): QuestionPromptId {
  // Bound the text retained per unresolved question and per session history entry.
  return id !== undefined && id.length > 1_024 ? null : id;
}

/** Older hooks omit IDs. Where both exist the native prompt IDs must agree. */
export function questionPromptIdsCompatible(a: QuestionPromptId, b: QuestionPromptId): boolean {
  return a !== null && b !== null && (a === undefined || b === undefined || a === b);
}
