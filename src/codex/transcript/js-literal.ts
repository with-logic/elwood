/**
 * Reads the plain JavaScript string literals in the exec snippets Codex's model writes (PRD
 * §7A.4, C-CODEX-19): `"…"`, `'…'`, and `` `…` `` templates without `${…}`. A literal that would
 * need running code, or uses an escape JSON lacks, reads as undefined.
 */

const quotes: ReadonlySet<string> = new Set(['"', "'", "`"]);
/** Escaped in JS, but plain characters in a JSON string. */
const plainInJson: ReadonlySet<string> = new Set(["'", "`", "$"]);
/** One backslash escape (its character captured), or a run of plain text. */
const escapeOrText = /\\(.)|[^\\]+/gs;

/** The decoded string literal that opens at `at`, and the index just past it. */
export function readStringLiteral(
  text: string,
  at: number,
): { readonly value: string; readonly end: number } | undefined {
  const end = literalEnd(text, at);
  if (end === undefined) return undefined;
  const value = decodeLiteralBody(text.slice(at + 1, end - 1));
  return value === undefined ? undefined : { value, end };
}

/**
 * The index just past the literal that opens at `start`. Undefined when no quote opens there,
 * the literal never closes, a template interpolates `${…}`, which would run code, or a `"…"` or
 * `'…'` literal holds a raw line break, which JavaScript rejects.
 */
function literalEnd(text: string, start: number): number | undefined {
  const quote = text[start];
  if (quote === undefined || !quotes.has(quote)) return undefined;
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") i += 1;
    else if (ch === quote) return i + 1;
    else if (quote === "`" ? ch === "$" && text[i + 1] === "{" : ch === "\n" || ch === "\r")
      return undefined;
  }
  return undefined;
}

/**
 * The string a literal's body spells, read by re-escaping it as a JSON string. Plain text is
 * JSON-encoded; `\'`, `` \` `` and `\$` are their plain characters; the escapes JSON shares
 * (`\"`, `\\`, `\n`, `\u…`) keep their meaning; one JSON lacks (`\x41`, `\0`) fails the parse.
 */
function decodeLiteralBody(body: string): string | undefined {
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
