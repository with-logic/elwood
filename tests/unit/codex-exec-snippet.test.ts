/**
 * Codex exec snippets as the model writes them (PRD §7A.4, C-CODEX-19): the one
 * `tools.exec_command({…})` call's `cmd` is read as JavaScript reads the object, from any plain
 * string literal, and every snippet that runs several calls or builds its command with code keeps
 * its raw text. docs/cli-behavior.md records the real shapes.
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { summarizeTranscriptItem } from "../../src/codex/transcript/index.ts";

const exec = (input: string) =>
  summarizeTranscriptItem({
    type: "response_item",
    payload: { type: "custom_tool_call", name: "exec", input },
  }).text;
const records163: readonly unknown[] = JSON.parse(
  readFileSync(
    new URL("../fixtures/codex-0.163.0/questions/async-turn-end-records.json", import.meta.url),
    "utf8",
  ),
);

describe("Codex exec snippets (C-CODEX-19)", () => {
  test("C-CODEX-19 an exec snippet's bare-key object literal is unwrapped", () => {
    // Real records: Codex 0.175.0's exec input, and a 0.163.0 one from a captured rollout.
    const input = 'text((await tools.exec_command({cmd:"echo ELWOOD_EXEC_MARKER_9f3"})).output)\n';
    expect(exec(input)).toBe("echo ELWOOD_EXEC_MARKER_9f3");
    expect(summarizeTranscriptItem(records163[3]).text).toBe("/bin/sleep 40");
    // Keys are read wherever spaces fall around them, and quoted keys still work.
    expect(
      exec('tools.exec_command({ cmd : "ls -la", "workdir":"/x",yield_time_ms: 10000 })'),
    ).toBe("ls -la");
    // `word:` text, commas and braces inside the command's string are not keys.
    expect(exec('tools.exec_command({cmd:"echo a:{b}, c:d"})')).toBe("echo a:{b}, c:d");
    // Read as JS reads the object: a later property wins, and a spread before `cmd` or a
    // shorthand harness field leaves the literal command in force.
    expect(exec('tools.exec_command({cmd:"rm x", cmd:"ls"})')).toBe("ls");
    expect(exec('tools.exec_command({...base, workdir, cmd:"ls", yield_time_ms})')).toBe("ls");
    // Other properties may hold any code; only `cmd` must be a string literal.
    expect(exec('tools.exec_command({cmd:"ls", yield_time_ms: 60 * (1000), env: {A: [1]},})')).toBe(
      "ls",
    );
  });

  test("C-CODEX-19 a command written as any plain JS string literal is unwrapped", () => {
    expect(exec(`tools.exec_command({cmd:'say "hi" it\\'s'})`)).toBe(`say "hi" it's`);
    // Multi-line and heredoc commands come as templates: raw newlines, \` and \$ escapes.
    const heredoc = "tools.exec_command({cmd:`cat <<'EOF'\n\\`x\\` \\$HOME\tEOF`})";
    expect(exec(heredoc)).toBe("cat <<'EOF'\n`x` $HOME\tEOF");
    // Escapes JSON shares keep their meaning.
    expect(exec('tools.exec_command({cmd:"a\\\\b \\u0041"})')).toBe("a\\b A");
  });

  test("C-CODEX-19 an exec snippet that is not one plain exec_command call keeps its raw text", () => {
    for (const input of [
      // Several commands: reporting one would drop the others.
      'await tools.exec_command({cmd:"cat notes"}); await tools.exec_command({cmd:"rm -rf build"});',
      "Promise.all([tools.exec_command({cmd:`a`}), tools.exec_command({cmd:`b`})])",
      // Another tool beside it (its input would go unreported), or no exec_command at all.
      'const r = await tools.exec_command({cmd:"python"}); await tools.write_stdin({chars:"1"});',
      'await tools.write_stdin({session_id: 1, chars: "y"});',
      // A command built by code: interpolation, a spread or shorthand that may override it, a
      // concatenation, an empty value, a JS-only escape.
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the snippet is JS source text.
      "tools.exec_command({cmd:`ls ${dir}`})",
      "jobs.map((x) => tools.exec_command({...x, yield_time_ms: 1}))",
      'tools.exec_command({cmd:"ls", cmd})',
      'tools.exec_command({cmd:"ls", ...rest})',
      'tools.exec_command({cmd:"\\x41"})',
      'tools.exec_command({cmd:"ls " + dir})',
      "tools.exec_command({cmd:})",
      // Not an object literal, or one a stray closer or a cut-off end breaks.
      "tools.exec_command(job)",
      'tools.exec_command({cmd:"ls")})',
      'tools.exec_command({cmd:"ls",',
      'tools.exec_command({"cmd',
      'tools.exec_command({"cmd"})',
      // Free text, such as a patch adding JS source, never reads as a command.
      '*** Add File: tasks.js\n+export const test = { command: "npm test" };',
    ]) {
      expect(exec(input), input).toBe(input);
    }
  });
});
