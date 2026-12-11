/** Read a native Claude prompt identity from hook or transcript metadata (PRD §5.4). */
export function claudePromptId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Older hooks can omit the turn ID. Two identified prompts match only by exact ID. */
export function claudePromptIdsCompatible(left: unknown, right: unknown): boolean {
  const a = claudePromptId(left);
  const b = claudePromptId(right);
  return a === undefined || b === undefined || a === b;
}
