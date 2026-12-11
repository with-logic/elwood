/** Read an opaque Claude identifier from hook or transcript metadata (PRD §5.4, §5.10). */
export function claudeIdentifier(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
