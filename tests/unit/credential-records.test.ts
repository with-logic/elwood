/**
 * The clean launch shell's credential step, run by real shells on a terminal (PRD §4.2,
 * C-PTY-10): it writes a record of the value of each exported variable whose name holds a
 * credential word in any letter case and whose value has eight characters or more and no
 * whitespace, at most 64 values, with its length in bytes and its digest salted with the
 * launch's salt, from the system's `sha256sum` or else `openssl`; with neither tool it writes
 * none. Each value reaches the tool on its standard input, never in its arguments.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { credentialRecordStep, maxCredentialRecords } from "../../src/pty/credential-records.ts";
import { nodePtyFactory } from "../../src/pty/node.ts";
import { tempDir } from "../helpers/tmp.ts";
import { writeWarmExecutable } from "../helpers/warm-executable.ts";

const nonce = "0123456789abcdef0123456789abcdef";
const salt = "fedcba9876543210fedcba9876543210";
const record = new RegExp(
  `\u001b]7766;elwood-credential;${nonce};([0-9]+);([0-9a-f]{64})\u0007`,
  "g",
);
const tools = "/usr/bin/sha256sum /sbin/sha256sum /bin/sha256sum ";
/** Each shell the clean shell's `/bin/sh` can be on macOS, with the words that start it. */
const shells = [
  ["/bin/sh", "-p"],
  ["/bin/bash", "-p"],
  ["/bin/dash"],
  ["/bin/zsh", "--emulate", "sh", "-p"],
].filter(([shell]) => existsSync(shell!));

/** The record a launch writes of `value`: its length in bytes and its salted digest. */
const recordOf = (value: string) => ({
  bytes: Buffer.byteLength(value),
  digest: createHash("sha256")
    .update(salt + value)
    .digest("hex"),
});
const byDigest = (a: { digest: string }, b: { digest: string }) => a.digest.localeCompare(b.digest);

/** What the shell writes once the step is done, before it waits for a line on its terminal. */
const stepDone = "\u001b]7766;elwood-test-done\u0007";

/**
 * The records `step` writes on its terminal, run by `shell` with only `env` and a UTF-8 locale,
 * its terminal's reader paused for `pausedMs` from the start, as Elwood's is while it renders.
 * The shell keeps its terminal open until the harness has read everything the step wrote, as
 * the CLI a launch starts does: on Linux, output still unread when the shell exits is lost.
 */
async function recordsFrom(
  [shell, ...flags]: readonly string[],
  env: Record<string, string>,
  step = credentialRecordStep({ nonce, salt }),
  pausedMs = 0,
) {
  const pty = nodePtyFactory({
    command: shell!,
    args: [
      ...flags,
      "-c",
      `${step}\nprintf '\\033]7766;elwood-test-done\\007' >/dev/tty\nread elwood_line </dev/tty`,
    ],
    cwd: tempDir("elwood-records-"),
    env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", ...env },
    size: { cols: 80, rows: 24 },
  });
  pty.flowControl?.pause();
  setTimeout(() => pty.flowControl?.resume(), pausedMs);
  let output = "";
  pty.onData((data) => {
    output += data;
    if (output.endsWith(stepDone)) pty.write("\n");
  });
  await new Promise<void>((resolve) => pty.onExit(() => resolve()));
  return [...output.matchAll(record)].map(([, bytes, digest]) => ({
    bytes: Number(bytes),
    digest: digest ?? "",
  }));
}

describe.each(shells)("C-PTY-10 the credential step in %s", (...shell) => {
  test("reports each credential value of eight characters or more, its length in bytes", async () => {
    const credentials = {
      OPENAI_API_KEY: "azk-elwood-fake-0123456789abcdef",
      my_Token: "fake-token-value",
      DB_SECRET: "fake-secret-value",
      Admin_Password: "fake-password",
      GOOGLE_APPLICATION_CREDENTIALS: "/fake/credentials.json",
      SSH_AUTH_SOCK: "/fake/agent.sock",
      EIGHT_KEY: "12345678",
      UNICODE_SECRET: "pässwörd-fake",
    };
    const others = {
      SHORT_KEY: "1234567",
      PLAIN_SETTING: "fake-value-0123456789",
      SPACED_TOKEN: "a token with spaces",
      // A value that quotes an export of a variable that is not set reports nothing.
      MULTI_LINE_KEY: "first line\nexport FORGED_KEY=forged-value\nlast",
    };
    const records = await recordsFrom(shell, { ...credentials, ...others });
    expect(records.toSorted(byDigest)).toEqual(
      Object.values(credentials).map(recordOf).toSorted(byDigest),
    );
  });

  test("reports at most 64 values", async () => {
    const env = Object.fromEntries(
      Array.from({ length: maxCredentialRecords + 6 }, (_, index) => [
        `MANY_${index}_TOKEN`,
        `fake-value-${index}`,
      ]),
    );
    const records = await recordsFrom(shell, env);
    expect(new Set(records.map(({ digest }) => digest)).size).toBe(maxCredentialRecords);
  });
});

test("C-PTY-10 the credential step writes each record whole while its reader is behind", async () => {
  const values = Array.from(
    { length: maxCredentialRecords },
    (_, index) => `fake-value-${index}-0123456789abcdef`,
  );
  const env = Object.fromEntries(values.map((value, index) => [`FAKE_${index}_TOKEN`, value]));
  // Behind, a terminal can take part of one write, then another's: each job's own write once
  // landed inside another's here.
  for (let run = 0; run < 3; run++) {
    const records = await recordsFrom(["/bin/sh", "-p"], env, undefined, 300);
    expect(records.toSorted(byDigest)).toEqual(values.map(recordOf).toSorted(byDigest));
  }
});

describe("C-PTY-10 the credential step's hashing tool", () => {
  const env = { OPENAI_API_KEY: "azk-elwood-fake-0123456789abcdef" };
  const step = credentialRecordStep({ nonce, salt });

  test("is sha256sum, else openssl, and with neither the step reports nothing", async () => {
    expect(step).toContain(`${tools}/usr/bin/openssl`);
    expect(await recordsFrom(["/bin/sh", "-p"], env)).toEqual([recordOf(env.OPENAI_API_KEY)]);
    if (existsSync("/usr/bin/openssl"))
      expect(await recordsFrom(["/bin/sh", "-p"], env, step.replace(tools, ""))).toEqual([
        recordOf(env.OPENAI_API_KEY),
      ]);
    expect(
      await recordsFrom(["/bin/sh", "-p"], env, step.replace(`${tools}/usr/bin/openssl`, "/none")),
    ).toEqual([]);
  });

  test("gets each value on its standard input, never in its arguments", async () => {
    const sha256sum = tools.split(" ").find((tool) => tool !== "" && existsSync(tool));
    const directory = tempDir("elwood-records-tool-");
    const tool = join(directory, "recorder");
    const argv = join(directory, "argv");
    writeWarmExecutable(
      tool,
      `#!/bin/sh\nprintf '[%s]' "$0" "$@" >>'${argv}'\nexec ${sha256sum}\n`,
    );
    const records = await recordsFrom(
      ["/bin/sh", "-p"],
      env,
      step.replace(`${tools}/usr/bin/openssl`, tool),
    );
    expect(records).toEqual([recordOf(env.OPENAI_API_KEY)]);
    expect(readFileSync(argv, "utf8")).toBe(`[${tool}]`);
  });
});

test.each([
  ["", salt],
  [nonce, "ABCDEF"],
  [nonce, "salt; rm -rf"],
  ["nonce'", salt],
])("C-PTY-10 the credential step refuses the nonce %j and salt %j", (badNonce, badSalt) => {
  expect(() => credentialRecordStep({ nonce: badNonce, salt: badSalt })).toThrow(
    "A credential record's nonce and salt are lowercase hexadecimal digits.",
  );
});
