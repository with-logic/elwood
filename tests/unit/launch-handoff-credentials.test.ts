/**
 * The launch writes a record of each of the CLI's credential values before its marker, a startup
 * file's exports included, then their count, and its reader removes the records and keeps the
 * test that masks those values where the CLI shows them whole (PRD §4.2, §5.4, C-PTY-10,
 * C-ATTN-06). Output from elsewhere can come between the records. Until the reader has as many
 * records as the count, the launch has not reported its credentials; a launch that counted
 * none, or a model that parses no session PTY, has no test.
 */
import { describe, expect, test } from "vitest";
import {
  type CredentialTest,
  maskCredentialValues,
} from "../../src/core/activity/credential-mask.ts";
import {
  type LaunchCredentialCheck,
  unreportedCredentials,
} from "../../src/core/activity/startup.ts";
import { maxCredentialRecords } from "../../src/pty/credential-records.ts";
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import { LaunchHandoffFilter, launchCredentialTest } from "../../src/terminal/launch/handoff.ts";
import { credentialCountRecord, credentialRecord } from "../helpers/launch-handoff.ts";
import { handoffShells, launchOutput } from "../helpers/login-shell-handoff.ts";

const key = "azk-elwood-fake-0123456789abcdef";

/** `check` as a test of reported values, failing the test when it is none. */
function reported(check: LaunchCredentialCheck): CredentialTest {
  if (check === undefined || check === unreportedCredentials)
    throw new Error(`the launch reported no values: ${check}`);
  return check;
}

describe.each(handoffShells)("C-PTY-10 C-ATTN-06 the real login shell %s", (shell) => {
  test("reports a key its startup file exports, which the reader then masks", async () => {
    const { output, handoff } = await launchOutput(
      shell,
      `export OPENAI_API_KEY='${key}'\nexport SHORT_TOKEN=1234567\n`,
      `printf 'the CLI shows %s' "$OPENAI_API_KEY"`,
    );
    const filter = new LaunchHandoffFilter(handoff);
    const passed = filter.strip(output);
    expect(passed).toContain(`the CLI shows ${key}`);
    expect(passed).not.toContain("\u001b]7766;");
    const credentials = reported(filter.credentialTest());
    expect(credentials.byteLengths).toEqual([key.length]);
    expect(maskCredentialValues(passed, credentials)).toContain("the CLI shows [REDACTED]");
  });
});

describe("C-PTY-10 C-ATTN-06 a reader's records", () => {
  const handoff = createLaunchHandoff();
  const record = credentialRecord(handoff, key);
  const count = (n: number) => credentialCountRecord(handoff, n);

  test("takes a record split across reads, with output between records", () => {
    const filter = new LaunchHandoffFilter(handoff);
    expect(filter.strip(`before ${record.slice(0, 50)}`)).toBe("before ");
    expect(filter.credentialTest()).toBe(unreportedCredentials);
    const other = credentialRecord(handoff, "another-fake-value");
    expect(filter.strip(`${record.slice(50)} between ${other}${count(2).slice(0, 60)}`)).toBe(
      " between ",
    );
    expect(filter.credentialTest()).toBe(unreportedCredentials);
    expect(filter.strip(`${count(2).slice(60)}${handoff.marker}after`)).toBe("after");
    const credentials = reported(filter.credentialTest());
    expect(credentials.byteLengths).toEqual([key.length, 18]);
    expect(credentials.matches(key)).toBe(true);
    expect(credentials.matches(`${key}x`)).toBe(false);
  });

  test("has not reported its credentials until it has as many records as its count", () => {
    const missing = new LaunchHandoffFilter(handoff);
    missing.strip(`${record}${count(2)}${handoff.marker}`);
    expect(missing.credentialTest()).toBe(unreportedCredentials);
    const uncounted = new LaunchHandoffFilter(handoff);
    uncounted.strip(`${record}${handoff.marker}shown`);
    expect(uncounted.credentialTest()).toBe(unreportedCredentials);
    // Another writer's output inside a record leaves the record's text as output.
    const split = new LaunchHandoffFilter(handoff);
    const output = split.strip(`${record.slice(0, 70)}other${record.slice(70)}${count(1)}`);
    expect(output).toBe(`${record.slice(0, 70)}other${record.slice(70)}`);
    expect(split.credentialTest()).toBe(unreportedCredentials);
  });

  test("has no test for a launch that counted no value, or a PTY with no handoff", () => {
    const filter = new LaunchHandoffFilter(handoff);
    expect(filter.strip(`${count(0)}${handoff.marker}shown ${key}`)).toBe(`shown ${key}`);
    expect(filter.credentialTest()).toBeUndefined();
    expect(new LaunchHandoffFilter(undefined).credentialTest()).toBeUndefined();
  });

  test("keeps at most 64 records", () => {
    const filter = new LaunchHandoffFilter(handoff);
    const values = Array.from(
      { length: maxCredentialRecords + 1 },
      (_, index) => `value-${index}-fake`,
    );
    const records = values.map((value) => credentialRecord(handoff, value)).join("");
    filter.strip(`${records}${count(maxCredentialRecords)}`);
    const credentials = reported(filter.credentialTest());
    expect(credentials.matches(values[maxCredentialRecords - 1]!)).toBe(true);
    expect(credentials.matches(values[maxCredentialRecords]!)).toBe(false);
  });

  test("has none without a terminal model, or for one that parses no session PTY", () => {
    expect(launchCredentialTest(undefined)).toBeUndefined();
    expect(launchCredentialTest({})).toBeUndefined();
  });
});
