/** The 18-line host preamble from the native first-paste regression (PRD §5.3, C-API-31). */
export function longPersona(replyRule: string): string {
  return [
    "You are a terse assistant embedded in a product.",
    ...Array.from({ length: 15 }, (_, i) => `Persona rule ${i + 1}: stay concise and factual.`),
    replyRule,
    "Do not use tools.",
  ].join("\n");
}
