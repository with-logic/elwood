/**
 * Unwraps a Codex tool call to the bare command it runs (PRD §7A.4, C-CODEX-19). A function
 * call's JSON `arguments` carry `command` (`["bash","-lc","…"]`) or `cmd`. The `exec` custom tool
 * carries JavaScript that the model writes. Its command is read only when the whole snippet is
 * one of the wrappers Codex's model writes around a single `tools.exec_command({…})` call whose
 * properties are all plain values, so the snippet can run nothing but that command. Any other
 * input keeps its raw text, so `toolInput` never names a command other than the one that ran.
 * docs/cli-behavior.md records the real shapes.
 */

import { isStringArray } from "../../core/predicates.ts";
import { jsonRecord } from "../questions/records.ts";
import { readStringLiteral } from "./js-literal.ts";

const resultName = String.raw`[A-Za-z_$][\w$]*`;
/**
 * The code before the call's object, from the snippet's first character: `text(await `,
 * `text((await `, or `const r = await `. No statement may come before it.
 */
const opening = new RegExp(
  String.raw`^\s*(?:text\(\s*(?<outputOf>\(\s*)?await\s+|const\s+(?<result>${resultName})\s*=\s*await\s+)tools\.exec_command\(\s*\{`,
);
/** After the object of `text(await …`: the call's `)` and `text`'s. */
const callClosing = /^\s*\)\s*\)[\s;]*$/;
/** After the object of `text((await …`: `)).output)`. */
const outputClosing = /^\s*\)\s*\)\s*\.output\s*\)[\s;]*$/;
const bareKey = /[A-Za-z_$][\w$]*/y;
/** A number, `true`, `false` or `null`; what follows must still end the property. */
const plainValue =
  /-?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?|true|false|null/y;
/** `load(key)`, which Codex's exec tool documents as returning the value stored under `key`. */
const loadCall = /load\(/y;
const space = /\s*/y;

/** One `key: value` property of the call's object; `stringValue` is set for a string literal. */
type Property = {
  readonly key: string;
  readonly stringValue: string | undefined;
  readonly next: number;
};

/**
 * The command a tool call runs, or undefined when the caller keeps the raw text: a function
 * call's JSON `arguments`, or the `exec` tool's snippet `input`. Any other tool's `input` is
 * never read, whatever its shape.
 */
export function toolCallCommand(tool: string, input: unknown, args: unknown): string | undefined {
  // As the summary's raw text does, a null `input` is as absent as a missing one.
  if (input === undefined || input === null) {
    const record = typeof args === "string" ? jsonRecord(args) : undefined;
    return record === undefined ? undefined : commandOf(record["command"] ?? record["cmd"]);
  }
  return tool === "exec" && typeof input === "string" ? snippetCommand(input) : undefined;
}

function commandOf(command: unknown): string | undefined {
  if (typeof command === "string") return command;
  return isStringArray(command) ? command.join(" ") : undefined;
}

function snippetCommand(snippet: string): string | undefined {
  const open = opening.exec(snippet);
  if (open === null) return undefined;
  const call = readCallObject(snippet, open[0].length);
  if (call === undefined) return undefined;
  const closing = closingAfter(open.groups?.["result"], open.groups?.["outputOf"] !== undefined);
  return closing.test(snippet.slice(call.end)) ? call.command : undefined;
}

/** What must follow the call's object: the rest of the wrapper its opening began. */
function closingAfter(result: string | undefined, outputOf: boolean): RegExp {
  if (result === undefined) return outputOf ? outputClosing : callClosing;
  const name = RegExp.escape(result);
  const shown = String.raw`${name}(?:\.output)?|JSON\.stringify\(\s*${name}\s*\)`;
  // `;` or a line break must end the `const` statement before `text(`.
  return new RegExp(String.raw`^\s*\)[ \t]*[;\n\r][\s;]*text\(\s*(?:${shown})\s*\)[\s;]*$`);
}

/**
 * The `cmd` of the object whose body starts at `start`, and the index just past its `}`. Every
 * property must be plain, `cmd` a string literal, and a later `cmd` wins, as in JavaScript. A
 * `command` property, which Codex's `exec_command` does not declare, keeps the raw text.
 */
function readCallObject(
  text: string,
  start: number,
): { readonly command: string; readonly end: number } | undefined {
  let command: string | undefined;
  let at = skipSpace(text, start);
  while (text[at] !== "}") {
    const property = readProperty(text, at);
    if (property === undefined || property.key === "command") return undefined;
    if (property.key === "cmd") command = property.stringValue;
    at = property.next;
  }
  return command === undefined ? undefined : { command, end: at + 1 };
}

/** The property at `at`, with `next` past its `,` or at the object's `}`. */
function readProperty(text: string, at: number): Property | undefined {
  bareKey.lastIndex = at;
  const bare = bareKey.exec(text)?.[0];
  const key =
    bare === undefined ? readStringLiteral(text, at) : { value: bare, end: bareKey.lastIndex };
  if (key === undefined) return undefined;
  const colon = skipSpace(text, key.end);
  if (text[colon] !== ":") return undefined;
  const value = readPlainValue(text, skipSpace(text, colon + 1));
  if (value === undefined) return undefined;
  const after = skipSpace(text, value.end);
  if (text[after] === "}") return { key: key.value, stringValue: value.string, next: after };
  if (text[after] !== ",") return undefined;
  return { key: key.value, stringValue: value.string, next: skipSpace(text, after + 1) };
}

/**
 * The plain value at `at`, which runs no code: a string literal (`string` is its text), a number,
 * `true`, `false`, `null`, or `load("…")`, which only reads a stored value.
 */
function readPlainValue(
  text: string,
  at: number,
): { readonly string: string | undefined; readonly end: number } | undefined {
  const literal = readStringLiteral(text, at);
  if (literal !== undefined) return { string: literal.value, end: literal.end };
  plainValue.lastIndex = at;
  if (plainValue.exec(text) !== null) return { string: undefined, end: plainValue.lastIndex };
  loadCall.lastIndex = at;
  if (loadCall.exec(text) === null) return undefined;
  const stored = readStringLiteral(text, skipSpace(text, loadCall.lastIndex));
  if (stored === undefined) return undefined;
  const close = skipSpace(text, stored.end);
  return text[close] === ")" ? { string: undefined, end: close + 1 } : undefined;
}

function skipSpace(text: string, at: number): number {
  space.lastIndex = at;
  space.exec(text);
  return space.lastIndex;
}
