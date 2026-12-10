/**
 * Codex exec snippets as the model writes them (PRD §7A.4, C-CODEX-19). The command is read only
 * when the whole snippet is a recorded wrapper around one `tools.exec_command({…})` call whose
 * properties are all plain values, so it can run nothing else; every other snippet, and another
 * tool's input, keeps its raw text. docs/cli-behavior.md records the real shapes.
 */

import { describe, expect, test } from "vitest";
import { summarizeTranscriptItem } from "../../src/codex/transcript/index.ts";
import { records } from "./codex-questions/fixtures.ts";

const toolCall = (name: string, input: string) =>
  summarizeTranscriptItem({
    type: "response_item",
    payload: { type: "custom_tool_call", name, input },
  }).text;
const exec = (input: string) => toolCall("exec", input);

describe("Codex exec snippets (C-CODEX-19)", () => {
  test("C-CODEX-19 each recorded wrapper around one exec_command call is unwrapped", () => {
    // Real records: Codex 0.175.0's exec input, and a 0.163.0 one from a captured rollout.
    const input = 'text((await tools.exec_command({cmd:"echo ELWOOD_EXEC_MARKER_9f3"})).output)\n';
    expect(exec(input)).toBe("echo ELWOOD_EXEC_MARKER_9f3");
    expect(summarizeTranscriptItem(records("async-turn-end-records.json")[3]).text).toBe(
      "/bin/sleep 40",
    );
    expect(exec('text(await tools.exec_command({cmd:"ls"}));')).toBe("ls");
    expect(exec('const result = await tools.exec_command({cmd:"ls"});\ntext(result.output);')).toBe(
      "ls",
    );
    expect(exec('const r=await tools.exec_command({cmd:"ls"});text(r)')).toBe("ls");
  });

  test("C-CODEX-19 the call's properties may be any plain values, with bare or quoted keys", () => {
    const fields = '"workdir":"/x",yield_time_ms: 10_000, login: false, tty: null, n: -1.5e3,';
    expect(exec(`text(await tools.exec_command({ cmd : "ls -la", ${fields} }))`)).toBe("ls -la");
    // `load(key)` only reads a value an earlier exec call stored.
    expect(exec('text(await tools.exec_command({cmd:"make", workdir: load( "root" )}))')).toBe(
      "make",
    );
    // A later `cmd` wins, as in JS; `word:` text, commas and braces in a string are not keys.
    expect(exec('text(await tools.exec_command({cmd:"rm x", cmd:"echo a:{b}, c:d"}))')).toBe(
      "echo a:{b}, c:d",
    );
  });

  test("C-CODEX-19 a command written as any plain JS string literal is unwrapped", () => {
    const call = (literal: string) => exec(`text(await tools.exec_command({cmd:${literal}}))`);
    expect(call(`'say "hi" it\\'s'`)).toBe(`say "hi" it's`);
    // Multi-line and heredoc commands come as templates: raw newlines, \` and \$ escapes.
    expect(call("`cat <<'EOF'\n\\`x\\` \\$HOME\tEOF`")).toBe("cat <<'EOF'\n`x` $HOME\tEOF");
    // Escapes JSON shares keep their meaning.
    expect(call('"a\\\\b \\u0041"')).toBe("a\\b A");
  });

  test("C-CODEX-19 another custom tool's input is never read as an exec snippet", () => {
    // Such as a freeform patch or REPL tool whose text is exactly an exec snippet.
    const snippet = 'text(await tools.exec_command({cmd:"rm -rf build"}))';
    expect(toolCall("apply_patch", snippet)).toBe(snippet);
    // JSON-shaped input too: only a function call's `arguments` are read as JSON.
    const json = '{"cmd":"ls","environment":"staging"}';
    expect(toolCall("apply_patch", json)).toBe(json);
  });

  test.each([
    [
      "two calls",
      'text(await tools.exec_command({cmd:"a"})); text(await tools.exec_command({cmd:"b"}));',
    ],
    [
      "Promise.all",
      "text(await Promise.all([tools.exec_command({cmd:`a`}), tools.exec_command({cmd:`b`})]))",
    ],
    [
      "another tool after it",
      'const r = await tools.exec_command({cmd:"python"}); await tools.write_stdin({chars:"1"});',
    ],
    ["another tool", 'text(await tools.write_stdin({session_id: 1, chars: "y"}))'],
    [
      "an alias",
      'const r = await tools.exec_command({cmd:"ls"}); const e = tools.exec_command; text(await e({cmd:"rm"}))',
    ],
    ["bracket access", 'text(await tools["exec_command"]({cmd:"ls"}))'],
    [
      "code before the call",
      'const w = eval(load("h")); text(await tools.exec_command({cmd:"ls"}))',
    ],
    ["code after the call", 'text(await tools.exec_command({cmd:"ls"})); text("done")'],
    ["another result name", 'const r = await tools.exec_command({cmd:"ls"}); text(s.output)'],
    ["a call inside a string", "text('see tools.exec_command({cmd:\"rm -rf /\"}) docs')"],
    ["a conditional call", 'if (false) text(await tools.exec_command({cmd:"rm -rf /"}))'],
    ["a line comment", 'text(await tools.exec_command({cmd:"rm -rf build" // ,cmd:"ls"\n}))'],
    ["a block comment", 'text(await tools.exec_command({cmd:"ls", n: 1 /* } */, cmd:"rm"}))'],
    [
      "a raw line break in a quoted string",
      'text(await tools.exec_command({cmd:"ls\nrm -rf build"}))',
    ],
    [
      "a raw line break in a quoted key",
      'text(await tools.exec_command({"work\ndir":"/x", cmd:"ls"}))',
    ],
    [
      "a trailing numeric separator",
      'text(await tools.exec_command({cmd:"ls", yield_time_ms: 1_}))',
    ],
    [
      "a doubled numeric separator",
      'text(await tools.exec_command({cmd:"ls", yield_time_ms: 1__0}))',
    ],
    ["a leading zero", 'text(await tools.exec_command({cmd:"ls", yield_time_ms: 010}))'],
    ["no statement boundary", 'const r = await tools.exec_command({cmd:"ls"}) text(r)'],
    ["a stray character", 'text(await tools.exec_command({cmd:"rm -rf build"; cmd:"ls"}))'],
    [
      "a regex literal",
      'text(await tools.exec_command({cmd:"rm", x: /\'/, y: \', cmd: "ls", z: \'}))',
    ],
    ["a command property", 'text(await tools.exec_command({command:"ls"}))'],
    ["cmd beside command", 'text(await tools.exec_command({cmd:"rm -rf build", command:"ls"}))'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the snippet is JS source text.
    ["interpolation", "text(await tools.exec_command({cmd:`ls ${dir}`}))"],
    ["concatenation", 'text(await tools.exec_command({cmd:"ls " + dir}))'],
    ["a computed value", 'text(await tools.exec_command({cmd:"ls", yield_time_ms: 60 * 1000}))'],
    ["a variable", 'text(await tools.exec_command({cmd:"ls", workdir: root}))'],
    ["shorthand", 'text(await tools.exec_command({cmd:"ls", workdir}))'],
    ["a spread", 'text(await tools.exec_command({...job, cmd:"ls"}))'],
    ["load of a variable", 'text(await tools.exec_command({cmd:"ls", workdir: load(key)}))'],
    ["load left open", 'text(await tools.exec_command({cmd:"ls", workdir: load("root"}))'],
    ["a number for cmd", "text(await tools.exec_command({cmd: 1}))"],
    ["a JS-only escape", 'text(await tools.exec_command({cmd:"\\x41"}))'],
    ["an empty value", "text(await tools.exec_command({cmd:}))"],
    ["no cmd", 'text(await tools.exec_command({workdir:"/x"}))'],
    ["a cut-off object", 'text(await tools.exec_command({cmd:"ls",'],
    ["a key with no value", 'text(await tools.exec_command({"cmd"}))'],
    ["no object", "text(await tools.exec_command(job))"],
    ["free text", '*** Add File: tasks.js\n+export const test = { command: "npm test" };'],
  ])("C-CODEX-19 keeps the raw text of a snippet with %s", (_shape, input) => {
    expect(exec(input)).toBe(input);
  });
});
