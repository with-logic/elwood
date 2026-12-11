/** Match native wording inside a caller-validated screen region (PRD §5.3, C-ATTN-04). */
export function normalizedScreenText(text: string): string {
  return text.trim().replace(/\s+/gu, " ").toLowerCase();
}
