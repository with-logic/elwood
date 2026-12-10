/**
 * The launch writes a record of each of the CLI's credential values before its marker, a startup
 * file's exports included, and its reader removes the records and keeps the test that masks
 * those values where the CLI shows them whole (PRD §4.2, §5.4, C-PTY-10, C-ATTN-06). Output from
 * elsewhere can come between the records. A launch that reported no value, or a model that parses
 * no session PTY, has no test.
 */
import { describe, expect, test } from "vitest";
import { maskCredentialValues } from "../../src/core/activity/credential-mask.ts";
import { maxCredentialRecords } from "../../src/pty/credential-records.ts";
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import { LaunchHandoffFilter, launchCredentialTest } from "../../src/terminal/launch/handoff.ts";
import { credentialRecord } from "../helpers/launch-handoff.ts";
import { handoffShells, launchOutput } from "../helpers/login-shell-handoff.ts";

const key = "azk-elwood-fake-0123456789abcdef";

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
    const credentials = filter.credentialTest();
    expect(credentials?.byteLengths).toEqual([key.length]);
    expect(maskCredentialValues(passed, credentials!)).toContain("the CLI shows [REDACTED]");
  });
});

describe("C-PTY-10 C-ATTN-06 a reader's records", () => {
  const handoff = createLaunchHandoff();
  const record = credentialRecord(handoff, key);

  test("takes a record split across reads, with output between records", () => {
    const filter = new LaunchHandoffFilter(handoff);
    expect(filter.strip(`before ${record.slice(0, 50)}`)).toBe("before ");
    expect(filter.credentialTest()).toBeUndefined();
    const other = credentialRecord(handoff, "another-fake-value");
    expect(filter.strip(`${record.slice(50)} between ${other}${handoff.marker}after`)).toBe(
      " between after",
    );
    expect(filter.credentialTest()?.byteLengths).toEqual([key.length, 18]);
    expect(filter.credentialTest()?.matches(key)).toBe(true);
    expect(filter.credentialTest()?.matches(`${key}x`)).toBe(false);
  });

  test("has no test for a launch that reported no value", () => {
    const filter = new LaunchHandoffFilter(handoff);
    expect(filter.strip(`${handoff.marker}shown ${key}`)).toBe(`shown ${key}`);
    expect(filter.credentialTest()).toBeUndefined();
    expect(new LaunchHandoffFilter(undefined).credentialTest()).toBeUndefined();
  });

  test("keeps at most 64 records", () => {
    const filter = new LaunchHandoffFilter(handoff);
    const values = Array.from(
      { length: maxCredentialRecords + 1 },
      (_, index) => `value-${index}-fake`,
    );
    filter.strip(values.map((value) => credentialRecord(handoff, value)).join(""));
    const credentials = filter.credentialTest();
    expect(credentials?.matches(values[maxCredentialRecords - 1]!)).toBe(true);
    expect(credentials?.matches(values[maxCredentialRecords]!)).toBe(false);
  });

  test("has none without a terminal model, or for one that parses no session PTY", () => {
    expect(launchCredentialTest(undefined)).toBeUndefined();
    expect(launchCredentialTest({})).toBeUndefined();
  });
});
