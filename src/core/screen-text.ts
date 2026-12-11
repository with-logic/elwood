/** Match native wording inside a caller-validated screen region (PRD §5.3, C-ATTN-04). */
export function normalizedScreenText(text: string): string {
  return text.trim().replace(/\s+/gu, " ").toLowerCase();
}

/** Return the first failed check by name. Neither matched nor unmatched screen text escapes. */
export function firstFailedScreenPart<Name extends string>(
  text: string,
  parts: readonly (readonly [Name, RegExp])[],
): Name | undefined {
  const normalized = normalizedScreenText(text);
  return parts.find(([, pattern]) => !pattern.test(normalized))?.[0];
}
