/**
 * The credential step's hashing tool and its failures (PRD §4.2, §5.4, C-PTY-10). The step uses
 * the system's `sha256sum`, else `openssl`. With neither tool, or a tool that fails, it still
 * counts each value it meant to report, so its count outnumbers its records and Elwood treats the
 * launch as unreported. With no `/usr/bin/sed`, or a `sed` that fails, it writes no count at
 * all. Each value reaches the
 * tool on its standard input, never in its arguments, and the step writes no file.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { credentialRecordStep } from "../../src/pty/credential-records.ts";
import {
  recordOf,
  runCredentialStep,
  type ShellCommand,
  stepNonce,
  stepSalt,
} from "../helpers/credential-step.ts";
import { tempDir } from "../helpers/tmp.ts";
import { writeWarmExecutable } from "../helpers/warm-executable.ts";

const sh: ShellCommand = ["/bin/sh", "-p"];
const value = "azk-elwood-fake-0123456789abcdef";
const env = { OPENAI_API_KEY: value };
const step = credentialRecordStep({ nonce: stepNonce, salt: stepSalt });
const sha256sums = "/usr/bin/sha256sum /sbin/sha256sum /bin/sha256sum ";
const tools = `${sha256sums}/usr/bin/openssl`;
/** A command that hashes its standard input, as the step's own tool would. */
const sha256sum = sha256sums.split(" ").find((tool) => tool !== "" && existsSync(tool));
const hasher = sha256sum ?? "/usr/bin/openssl dgst -sha256";

/** The step, hashing with a script of `body` in place of the system's tools. */
function withTool(body: string) {
  const tool = join(tempDir("elwood-records-tool-"), "tool");
  writeWarmExecutable(tool, `#!/bin/sh\n${body}\n`);
  return { tool, step: step.replace(tools, tool) };
}

describe("C-PTY-10 the credential step's hashing tool", () => {
  test("is sha256sum, else openssl, and with neither the count outnumbers the records", async () => {
    expect(step).toContain(tools);
    expect(await runCredentialStep(sh, env)).toEqual({ records: [recordOf(value)], count: 1 });
    if (existsSync("/usr/bin/openssl"))
      expect(await runCredentialStep(sh, env, { step: step.replace(sha256sums, "") })).toEqual({
        records: [recordOf(value)],
        count: 1,
      });
    expect(await runCredentialStep(sh, env, { step: step.replace(tools, "/none") })).toEqual({
      records: [],
      count: 1,
    });
  });

  test.each([
    ["exits with an error", `cat >/dev/null\nexit 1`],
    ["prints no digest", `cat >/dev/null\necho 'not a digest  -'`],
    ["prints a short digest", `cat >/dev/null\necho '${"1".repeat(63)}  -'`],
  ])("that %s leaves the count outnumbering the records", async (_, body) => {
    expect(await runCredentialStep(sh, env, { step: withTool(body).step })).toEqual({
      records: [],
      count: 1,
    });
  });

  test("gets each value on its standard input, never in its arguments", async () => {
    const argv = join(tempDir("elwood-records-argv-"), "argv");
    const { tool, step: recorded } = withTool(
      `printf '[%s]' "$0" "$@" >>'${argv}'\nexec ${hasher}`,
    );
    expect(await runCredentialStep(sh, env, { step: recorded })).toEqual({
      records: [recordOf(value)],
      count: 1,
    });
    expect(readFileSync(argv, "utf8")).toBe(`[${tool}]`);
  });
});

test("C-PTY-10 the credential step writes no count and no record without /usr/bin/sed", async () => {
  const guard = "[ -x /usr/bin/sed ] || exit";
  expect(step).toContain(guard);
  const noSed = step.replace(guard, "[ -x /none/sed ] || exit");
  expect(await runCredentialStep(sh, env, { step: noSed })).toEqual({ records: [] });
});

test.each([
  ["fails", "cat >/dev/null\nexit 1"],
  ["lists one name, then fails", `/usr/bin/sed "$@" | head -n 1\nexit 1`],
])("C-PTY-10 the credential step writes no count when its sed %s", async (_, body) => {
  const sed = join(tempDir("elwood-records-sed-"), "sed");
  writeWarmExecutable(sed, `#!/bin/sh\n${body}\n`);
  const pipe = "| /usr/bin/sed -n";
  expect(step).toContain(pipe);
  const twoKeys = { ...env, ZZZ_TOKEN: "fake-value-zzzz" };
  const failing = step.replace(pipe, `| ${sed} -n`);
  expect(await runCredentialStep(sh, twoKeys, { step: failing })).toEqual({ records: [] });
});

test("C-PTY-10 the credential step writes no file in its directory or TMPDIR", async () => {
  const directory = tempDir("elwood-records-files-");
  expect(await runCredentialStep(sh, env, { directory })).toEqual({
    records: [recordOf(value)],
    count: 1,
  });
  expect(readdirSync(directory)).toEqual([]);
});
