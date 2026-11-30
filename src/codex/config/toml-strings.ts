/** Decodes basic TOML strings and keys for Codex config reads (PRD §5.3, C-API-23 and C-API-28). */

const escapeSequence =
  /\\(?:([ \t]*\r?\n[ \t\r\n]*)|(["\\btnfr])|(u[\da-fA-F]{4}|U[\da-fA-F]{8})|.)?/g;
const shortEscapes = {
  '"': '"',
  "\\": "\\",
  b: "\b",
  t: "\t",
  n: "\n",
  f: "\f",
  r: "\r",
};

/** Decode once. A malformed escape leaves the assignment unconfirmed for config restore. */
export function decodeBasicTomlString(text: string): string | undefined {
  let malformed = false;
  const decoded = text.replace(
    escapeSequence,
    (matched, continuation?: string, short?: keyof typeof shortEscapes, unicode?: string) => {
      if (continuation !== undefined) return "";
      if (short !== undefined) return shortEscapes[short];
      if (unicode !== undefined) {
        const codePoint = Number.parseInt(unicode.slice(1), 16);
        if (codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff))
          return String.fromCodePoint(codePoint);
      }
      malformed = true;
      return matched;
    },
  );
  return malformed ? undefined : decoded;
}
