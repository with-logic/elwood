/**
 * Unwraps a Codex exec call to the bare command it runs (PRD §7A.4, C-CODEX-19). A function call
 * carries JSON `arguments`: `{"command":["bash","-lc","…"]}` or `{"cmd":"…"}`. The `exec` tool
 * carries JavaScript that the model writes, such as
 * `text((await tools.exec_command({cmd:"ls"})).output)`, with bare or quoted keys (bare in every
 * record since at least Codex 0.163.0) and any kind of string literal. Only a snippet whose one
 * tool call is `tools.exec_command({…})` with a plain string `cmd` is unwrapped. Any other
 * snippet, such as one that runs several commands or builds its command with code, keeps its raw
 * text, so the caller never drops or misreports a command.
 */

import { isStringArray } from "../../core/predicates.ts";
import { jsonRecord } from "../questions/records.ts";
import { isQuote, literalEnd, readStringLiteral } from "./js-literal.ts";

const toolCall = /\btools\.([A-Za-z_$][\w$]*)\s*\(\s*/g;
const identifier = /[A-Za-z_$][\w$]*/y;
const space = /\s*/y;
const opens: ReadonlySet<string> = new Set(["(", "[", "{"]);
const closes: ReadonlySet<string> = new Set([")", "]", "}"]);

/** A property of the call's object; a spread (`...x`) has no key and may carry any. */
type Property = { readonly key: string | undefined; readonly value: string; readonly next: number };

/** The command `input` runs, or undefined when the caller must keep the raw text. */
export function extractCommand(input: string): string | undefined {
  const args = jsonRecord(input);
  if (args !== undefined) return commandOf(args["command"] ?? args["cmd"]);
  const [call, ...others] = input.matchAll(toolCall);
  if (call === undefined || others.length > 0 || call[1] !== "exec_command") return undefined;
  const open = call.index + call[0].length;
  return input[open] === "{" ? commandProperty(input, open + 1) : undefined;
}

function commandOf(command: unknown): string | undefined {
  if (typeof command === "string") return command;
  return isStringArray(command) ? command.join(" ") : undefined;
}

/**
 * The `cmd` (or `command`) of the object literal whose body starts at `start`, read as JS reads
 * it: a later property wins, a spread may carry its own `cmd`, and shorthand `{cmd}` names a
 * variable. The command counts only when the winning value is a whole string literal, and the
 * object must parse to its closing `}`.
 */
function commandProperty(text: string, start: number): string | undefined {
  let command: string | undefined;
  for (let at = skipSpace(text, start); text[at] !== "}"; ) {
    const property = readProperty(text, at);
    if (property === undefined) return undefined;
    if (property.key === undefined) command = undefined;
    else if (property.key === "cmd" || property.key === "command") {
      const literal = readStringLiteral(property.value, 0);
      command = literal?.end === property.value.length ? literal.value : undefined;
    }
    at = skipSpace(text, property.next);
  }
  return command;
}

/**
 * One property at `at`: `key: value`, a spread `...value`, or shorthand `key` (which stands for
 * `key: key`). `next` is past its `,`, or at the object's `}`.
 */
function readProperty(text: string, at: number): Property | undefined {
  if (text.startsWith("...", at)) return propertyValue(text, undefined, at + 3);
  identifier.lastIndex = at;
  const bare = identifier.exec(text)?.[0];
  const key =
    bare === undefined ? readStringLiteral(text, at) : { value: bare, end: at + bare.length };
  if (key === undefined) return undefined;
  const after = skipSpace(text, key.end);
  if (bare !== undefined && (text[after] === "," || text[after] === "}")) {
    return { key: bare, value: bare, next: text[after] === "," ? after + 1 : after };
  }
  return text[after] === ":" ? propertyValue(text, key.value, after + 1) : undefined;
}

function propertyValue(text: string, key: string | undefined, start: number) {
  const end = valueEnd(text, start);
  if (end === undefined) return undefined;
  const value = text.slice(start, end).trim();
  return { key, value, next: text[end] === "," ? end + 1 : end };
}

/** The index of the `,` or `}` that ends the value starting at `start`, skipping nested code. */
function valueEnd(text: string, start: number): number | undefined {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (isQuote(ch)) {
      const end = literalEnd(text, i);
      if (end === undefined) return undefined;
      i = end - 1;
    } else if (depth === 0 && (ch === "," || ch === "}")) return i;
    else if (opens.has(ch)) depth += 1;
    else if (closes.has(ch) && --depth < 0) return undefined;
  }
  return undefined;
}

function skipSpace(text: string, at: number): number {
  space.lastIndex = at;
  space.exec(text);
  return space.lastIndex;
}
