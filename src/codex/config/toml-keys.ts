/**
 * Scans Codex config.toml text by line rather than parsing TOML, and never reads text inside
 * a multiline string as a key or a header. `configuredCodexString` reads a string key by the
 * rule PRD §5.3 gives for the configured default model (`isDefault`, C-API-23).
 * `withoutRootKeys` drops root assignments for the `setModel` restore's comparison
 * (C-CODEX-14).
 */

const tableHeader = /^\s*\[/;
const profileTable = /^\s*\[\s*profiles\.(?:"([^"]+)"|'([^']+)'|([\w-]+))\s*\]/;
const assignment = /^\s*([\w-]+)\s*=\s*/;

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

/**
 * `configText` without its root assignments to `keys`, each with the lines its multiline
 * value runs on to. A header inside a multiline string does not end the root, and an
 * assignment inside one is value text, so it stays.
 */
export function withoutRootKeys(configText: string, keys: readonly string[]): string {
  const raw = configText.split("\n");
  const lines = keyLines(raw);
  const root = tableBody(lines, -1);
  const kept: string[] = [];
  let dropping = false;
  for (const [at, line] of raw.entries()) {
    const inRoot = at < root.end;
    const keyText = lines[at];
    // A line inside a multiline string keeps `dropping` as its key's line set it, so a
    // dropped key's multiline value goes with it.
    if (inRoot && keyText !== undefined) {
      dropping = keys.includes(assignment.exec(keyText)?.[1] ?? "");
    }
    if (!(inRoot && dropping)) kept.push(line);
  }
  return kept.join("\n");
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
    else if (text.startsWith(delimiter, at)) return at;
  }
  return -1;
}

/** The lines after the header at `header` (-1 for the root) up to the next header. */
function tableBody(lines: readonly (string | undefined)[], header: number): Body {
  const start = header + 1;
  const next = lines.findIndex(
    (line, at) => at >= start && line !== undefined && tableHeader.test(line),
  );
  return { start, end: next < 0 ? lines.length : next };
}

/** The `<name>` of a `[profiles.<name>]` header line, else undefined. */
function profileNameFromTableHeader(line: string | undefined): string | undefined {
  const match = profileTable.exec(line ?? "");
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

/** The string the first string assignment to the bare key `key` in `body` sets, else undefined. */
function stringValue(
  raw: readonly string[],
  lines: readonly (string | undefined)[],
  { start, end }: Body,
  key: string,
): string | undefined {
  for (let at = start; at < end; at += 1) {
    const match = assignment.exec(lines[at] ?? "");
    if (match?.[1] !== key) continue;
    const value = stringAt(raw.slice(at).join("\n"), match[0].length);
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * The string opening at `at` in `text`, in any of TOML's four forms. A multiline one can run
 * on to later lines, and loses the newline right after its opening delimiter, as TOML reads
 * it (Codex 0.172 measured, docs/cli-behavior.md). Escapes are not decoded. Undefined when no
 * string opens there or it does not close.
 */
function stringAt(text: string, at: number): string | undefined {
  const delimiter = stringOpening(text, at);
  if (delimiter === undefined) return undefined;
  const start = at + delimiter.length;
  const close = closingIndex(text, start, delimiter);
  if (close < 0) return undefined;
  const value = text.slice(start, close);
  if (delimiter.length === 3) return value.replace(/^\r?\n/, "");
  return value.includes("\n") ? undefined : value;
}
