/**
 * The clean launch shell's credential step, run by real shells on a terminal (PRD §4.2,
 * C-PTY-10): it writes a record of the value of each exported variable whose name holds a
 * credential word in any letter case and whose value has eight characters or more and no
 * whitespace, at most 64 values, with its length in bytes and its digest salted with the
 * launch's salt, then the count of the values it meant to report. Its hashing tool is tested in
 * `credential-records-tool.test.ts`.
 */
import { existsSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { credentialRecordStep, maxCredentialRecords } from "../../src/pty/credential-records.ts";
import {
  byDigest,
  recordOf,
  runCredentialStep,
  type ShellCommand,
  stepNonce,
  stepSalt,
} from "../helpers/credential-step.ts";

/** Each shell the clean shell's `/bin/sh` can be on macOS, with the words that start it. */
const shells = (
  [
    ["/bin/sh", "-p"],
    ["/bin/bash", "-p"],
    ["/bin/dash"],
    ["/bin/zsh", "--emulate", "sh", "-p"],
  ] satisfies ShellCommand[]
)
  .filter(([shell]) => existsSync(shell))
  .map((shell) => ({ shell, name: shell[0] }));

describe.each(shells)("C-PTY-10 the credential step in $name", ({ shell }) => {
  test("reports each credential value of eight characters or more, its length in bytes", async () => {
    const credentials = {
      OPENAI_API_KEY: "azk-elwood-fake-0123456789abcdef",
      my_Token: "fake-token-value",
      DB_SECRET: "fake-secret-value",
      Admin_Password: "fake-password",
      GOOGLE_APPLICATION_CREDENTIALS: "/fake/credentials.json",
      SSH_AUTH_SOCK: "/fake/agent.sock",
      EIGHT_KEY: "eight-ch",
      UNICODE_SECRET: "pässwörd-fake",
    };
    const others = {
      SHORT_KEY: "seven-c",
      PLAIN_SETTING: "fake-value-0123456789",
      SPACED_TOKEN: "a token with spaces",
      // A value that quotes an export of a variable that is not set reports nothing.
      MULTI_LINE_KEY: "first line\nexport FORGED_KEY=forged-value\nlast",
    };
    const { records, count, output } = await runCredentialStep(shell, {
      ...credentials,
      ...others,
    });
    expect(records.toSorted(byDigest)).toEqual(
      Object.values(credentials).map(recordOf).toSorted(byDigest),
    );
    expect(count).toBe(Object.keys(credentials).length);
    // Only digests reach the terminal, never a value.
    for (const value of [...Object.values(credentials), ...Object.values(others)])
      expect(output).not.toContain(value);
  });

  test("counts a value the masking cannot match, with no record of it", async () => {
    const env = {
      // Box drawing (U+2500, U+257F), a block element (U+2580) and a geometric shape (U+25BF).
      FRAMED_KEY: "fake─value-0123",
      EDGE_TOKEN: "fake╿value-0123",
      BLOCK_SECRET: "fake▀value-0123",
      SHAPE_PASSWORD: "fake▿value-0123",
      PLAIN_AUTH: "fake-value-0123",
    };
    const { records, count, output } = await runCredentialStep(shell, env);
    expect(records).toEqual([recordOf(env.PLAIN_AUTH)]);
    expect(count).toBe(Object.keys(env).length);
    for (const value of Object.values(env)) expect(output).not.toContain(value);
  });

  test("counts each name once, though a value's lines repeat it", async () => {
    const env = {
      AAA_KEY: "fake-value-aaaa",
      // `export -p` prints this value's lines as they are: each reads as an export of AAA_KEY.
      MULTI_LINE: Array.from(
        { length: maxCredentialRecords + 6 },
        () => "export AAA_KEY=forged-value",
      ).join("\n"),
      ZZZ_TOKEN: "fake-value-zzzz",
    };
    const { records, count } = await runCredentialStep(shell, env);
    expect(records.toSorted(byDigest)).toEqual(
      [env.AAA_KEY, env.ZZZ_TOKEN].map(recordOf).toSorted(byDigest),
    );
    expect(count).toBe(2);
  });

  test("reports at most 64 values", async () => {
    const env = Object.fromEntries(
      Array.from({ length: maxCredentialRecords + 6 }, (_, index) => [
        `MANY_${index}_TOKEN`,
        `fake-value-${index}`,
      ]),
    );
    const { records, count } = await runCredentialStep(shell, env);
    expect(new Set(records.map(({ digest }) => digest)).size).toBe(maxCredentialRecords);
    expect(count).toBe(maxCredentialRecords);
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
    const { records, count } = await runCredentialStep(["/bin/sh", "-p"], env, { pausedMs: 300 });
    expect(records.toSorted(byDigest)).toEqual(values.map(recordOf).toSorted(byDigest));
    expect(count).toBe(maxCredentialRecords);
  }
});

test.each([
  ["", stepSalt],
  [stepNonce, "ABCDEF"],
  [stepNonce, "salt; rm -rf"],
  ["nonce'", stepSalt],
])("C-PTY-10 the credential step refuses the nonce %j and salt %j", (badNonce, badSalt) => {
  expect(() => credentialRecordStep({ nonce: badNonce, salt: badSalt })).toThrow(
    "A credential record's nonce and salt are lowercase hexadecimal digits.",
  );
});
