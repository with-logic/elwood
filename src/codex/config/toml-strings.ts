/** Decodes basic TOML strings and keys for Codex config reads (PRD §5.3, C-API-23 and C-API-28). */

const escapeSequence = /\\(?:([ \t]*\r?\n[ \t\r\n]*)|(u[\da-fA-F]{4}|U[\da-fA-F]{8})|(.))?/g;
const shortEscapes = new Map([
  ['"', '"'],
  ["\\", "\\"],
  ["b", "\b"],
  ["t", "\t"],
  ["n", "\n"],
  ["f", "\f"],
  ["r", "\r"],
]);

/**
 * The captures are a line continuation, a Unicode escape, or a candidate short escape.
 * Decode each sequence once so TOML `\\\\n` becomes a literal backslash and n, not a newline.
 * An unknown escape or a dangling backslash leaves the assignment unconfirmed.
 */
export function decodeBasicTomlString(text: string): string | undefined {
  let malformed = false;
  const decoded = text.replace(
    escapeSequence,
    (matched, continuation?: string, unicode?: string, short?: string) => {
      if (continuation !== undefined) return "";
      const replacement = shortEscapes.get(short ?? "");
      if (replacement !== undefined) return replacement;
      if (unicode !== undefined) {
        const codePoint = Number.parseInt(unicode.slice(1), 16);
        // A Unicode scalar must fit through U+10FFFF and exclude the surrogate range.
        if (codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff))
          return String.fromCodePoint(codePoint);
      }
      malformed = true;
      return matched;
    },
  );
  return malformed ? undefined : decoded;
}
