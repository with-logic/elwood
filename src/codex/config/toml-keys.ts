/**
 * Scans Codex config.toml text by line rather than parsing TOML, and never reads text inside
 * a multiline string as a key or a header. `configuredCodexString` reads a string key by the
 * rule PRD §5.3 gives for the configured default model (`isDefault`, C-API-23), and
 * `rootCodexString` a root key alone (C-API-28). `withoutRootKeys` drops root assignments for
 * the `setModel` restore's comparison (C-CODEX-14).
 */

import { decodeBasicTomlString } from "./toml-strings.ts";

const tableHeader = /^\s*\[/;
const profileTable = /^\s*\[\s*profiles\.(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([\w-]+))\s*\]/;
const assignment = /^\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([\w-]+))\s*=\s*/;

/** The lines from `start` up to, not including, `end`. */
type Body = { readonly start: number; readonly end: number };

/**
 * The keys read through `configuredCodexString`. Add one only once the real CLI shows that
 * Codex resolves it by the same rule: profiles do not set every key, and Codex 0.172 reads a
 * profile from its own file instead (docs/cli-behavior.md).
 */
export type CodexConfigStringKey = "model";

/**
 * The string value of `key` for a plain launch with config text `configText`: the value in
 * the `[profiles.<name>]` table the root `profile` key names, else the root value. TOML
 * requires root keys to precede the first table header, so the key inside any other table is
 * never read. Undefined when neither sets it to a string.
 */
export function configuredCodexString(
  configText: string,
  key: CodexConfigStringKey,
): string | undefined {
  const raw = configText.split("\n");
  const lines = keyLines(raw);
  const read = (body: Body, name: string) => stringValue(raw, lines, body, name);
  const root = tableBody(lines, -1);
  const profile = read(root, "profile");
  const selected =
    profile === undefined
      ? -1
      : lines.findIndex((line) => profileNameFromTableHeader(line) === profile);
  return (selected < 0 ? undefined : read(tableBody(lines, selected), key)) ?? read(root, key);
}

/** Codex 0.172 reads this key from the root config and from a selected profile file. */
export type CodexRootStringKey = "model_reasoning_effort";

/** The string value of the root `key` in `configText`, else undefined. */
export function rootCodexString(configText: string, key: CodexRootStringKey): string | undefined {
  const raw = configText.split("\n");
  const lines = keyLines(raw);
  return stringValue(raw, lines, tableBody(lines, -1), key);
}

/**
 * A comparison of config text with confirmed root string assignments to `keys` omitted.
 * Keep inline comments distinct from ordinary lines and preserve incomplete edits verbatim.
 */
export function withoutRootKeys(configText: string, keys: readonly string[]): string {
  const raw = configText.split("\n");
  const lines = keyLines(raw);
  const root = tableBody(lines, -1);
  const kept: (string | readonly [key: string, comment: string])[] = [];
  for (let at = 0; at < raw.length; at += 1) {
    const match = at < root.end ? assignment.exec(lines[at] ?? "") : null;
    const key = keyFromMatch(match) ?? "";
    const span =
      match !== null && keys.includes(key) ? stringSpan(raw, at, match[0].length) : undefined;
    if (span === undefined || !/^[ \t\r]*(?:#[^\n]*)?$/.test(span.suffix)) {
      kept.push(raw[at]!);
      continue;
    }
    if (span.suffix.includes("#")) kept.push([key, span.suffix]);
    at = span.last;
  }
  return JSON.stringify(kept);
}

/**
 * Each line's text, or undefined for a line that starts inside a multiline string: that text
 * is a value (an instruction quoting `model = "…"`, say), never a key or a header.
 */
function keyLines(raw: readonly string[]): readonly (string | undefined)[] {
  let open: string | undefined;
  return raw.map((line) => {
    const inValue = open !== undefined;
    open = openAtLineEnd(line, open);
    return inValue ? undefined : line;
  });
}

/** The multiline-string delimiter still open after `line`, given the one open before it. */
function openAtLineEnd(line: string, openAtStart: string | undefined): string | undefined {
  let open = openAtStart;
  let at = 0;
  while (at < line.length) {
    if (open === undefined && line[at] === "#") return undefined;
    const delimiter = open ?? stringOpening(line, at);
    if (delimiter === undefined) {
      at += 1;
      continue;
    }
    const close = closingIndex(line, open === undefined ? at + delimiter.length : at, delimiter);
    // A single-line string cannot span lines; an unterminated one just ends this line.
    if (close < 0) return delimiter.length === 3 ? delimiter : undefined;
    open = undefined;
    at = close + delimiter.length;
  }
  return open;
}

/** The delimiter of a string opening at `at`, the multiline form before the plain quote. */
function stringOpening(line: string, at: number): string | undefined {
  const quote = line[at];
  if (quote !== '"' && quote !== "'") return undefined;
  return line.startsWith(quote.repeat(3), at) ? quote.repeat(3) : quote;
}

/** Where `delimiter` closes, from `from`; basic (`"`) strings skip backslash escapes. */
function closingIndex(text: string, from: number, delimiter: string): number {
  for (let at = from; at < text.length; at += 1) {
    if (delimiter.startsWith('"') && text[at] === "\\") at += 1;
    else if (text.startsWith(delimiter, at)) {
      // One or two quotes may appear immediately inside a multiline delimiter.
      if (delimiter.length !== 3 || text[at + 3] !== delimiter[0]) return at;
      return text[at + 4] === delimiter[0] ? at + 2 : at + 1;
    }
  }
  return -1;
}

/** The lines after the header at `header` (-1 for the root) up to the next header. */
function tableBody(lines: readonly (string | undefined)[], header: number): Body {
  const start = header + 1;
  for (let at = start; at < lines.length; at += 1) {
    const line = lines[at];
    if (line !== undefined && tableHeader.test(line)) return { start, end: at };
  }
  return { start, end: lines.length };
}

/** The `<name>` of a `[profiles.<name>]` header line, else undefined. */
function profileNameFromTableHeader(line: string | undefined): string | undefined {
  return keyFromMatch(profileTable.exec(line ?? ""));
}

/** Both key patterns capture a basic, literal, or bare key, in that order. */
function keyFromMatch(match: RegExpExecArray | null): string | undefined {
  const basic = match?.[1];
  return basic === undefined ? (match?.[2] ?? match?.[3]) : decodeBasicTomlString(basic);
}

/** The string the first assignment to `key` in `body` sets, else undefined. */
function stringValue(
  raw: readonly string[],
  lines: readonly (string | undefined)[],
  { start, end }: Body,
  key: string,
): string | undefined {
  for (let at = start; at < end; at += 1) {
    const match = assignment.exec(lines[at] ?? "");
    if (match === null || keyFromMatch(match) !== key) continue;
    const span = stringSpan(raw, at, match[0].length);
    if (span !== undefined) return span.value;
  }
  return undefined;
}

/**
 * A string value and the remainder of its closing line. Read only enough lines to find its
 * delimiter. Multiline values drop the opening newline. Basic strings decode escapes.
 */
function stringSpan(raw: readonly string[], row: number, column: number) {
  const delimiter = stringOpening(raw[row]!, column);
  if (delimiter === undefined) return undefined;
  let start = column + delimiter.length;
  const parts: string[] = [];
  for (let last = row; last < raw.length; last += 1) {
    const line = raw[last]!;
    const close = closingIndex(line, start, delimiter);
    if (close >= 0) {
      parts.push(line.slice(start, close));
      const text = parts.join("\n");
      const content = delimiter.length === 3 ? text.replace(/^\r?\n/, "") : text;
      const value = delimiter[0] === '"' ? decodeBasicTomlString(content) : content;
      return value === undefined
        ? undefined
        : { value, last, suffix: line.slice(close + delimiter.length) };
    }
    if (delimiter.length !== 3) return undefined;
    parts.push(line.slice(start));
    start = 0;
  }
  return undefined;
}
