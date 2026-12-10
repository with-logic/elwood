/**
 * Reads the plain JavaScript string literals in the exec snippets Codex's model writes (PRD
 * §7A.4, C-CODEX-19): `"…"`, `'…'`, and `` `…` `` templates without `${…}`. A literal that
 * would need running code, or uses an escape JSON cannot express, reads as undefined.
 */

const quotes: ReadonlySet<string> = new Set(['"', "'", "`"]);
/** Escaped in JS, but plain characters in a JSON string. */
const plainInJson: ReadonlySet<string> = new Set(["'", "`", "$"]);
/** One backslash escape (its character captured), or a run of plain text. */
const escapeOrText = /\\(.)|[^\\]+/gs;

/** Whether `ch` opens a string literal. */
export function isQuote(ch: string): boolean {
  return quotes.has(ch);
}

/**
 * The index just past the literal whose quote is at `start`, skipping escapes. Undefined when it
 * never closes, or when a template interpolates: its end is then code, not text.
 */
export function literalEnd(text: string, start: number): number | undefined {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") i += 1;
    else if (ch === quote) return i + 1;
    else if (quote === "`" && ch === "$" && text[i + 1] === "{") return undefined;
  }
  return undefined;
}

/** The value of the string literal at `at`, and the index just past it. */
export function readStringLiteral(
  text: string,
  at: number,
): { readonly value: string; readonly end: number } | undefined {
  if (!isQuote(text[at] ?? "")) return undefined;
  const end = literalEnd(text, at);
  const value = end === undefined ? undefined : jsonString(text.slice(at + 1, end - 1));
  return value === undefined ? undefined : { value, end: end as number };
}

/**
 * Re-escapes a literal's body as a JSON string and parses it. Plain text is JSON-encoded; the
 * escapes JSON shares (`\"`, `\\`, `\n`, `\u…`) keep their meaning, and one JSON lacks
 * (`\x41`, `\0`) fails the parse.
 */
function jsonString(body: string): string | undefined {
  const json = body.replace(escapeOrText, (match, escaped: string | undefined) => {
    if (escaped === undefined) return JSON.stringify(match).slice(1, -1);
    return plainInJson.has(escaped) ? escaped : match;
  });
  try {
    return JSON.parse(`"${json}"`) as string;
  } catch {
    return undefined;
  }
}
