/**
 * Reading a launch's handoff in its output (PRD §4.2, C-PTY-10): each credential record, its
 * head, a length of at most seven digits, `;`, 64 lowercase hexadecimal digits and `BEL`, and the
 * count record, its head, `count;`, a count of at most two digits and `BEL`, is removed up to the
 * marker, with output between them kept. A record head that a malformed tail follows is output;
 * the end of the text that can still begin a record or the marker is held.
 */
import { describe, expect, test } from "vitest";
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import { scanHandoff } from "../../src/terminal/launch/scan.ts";
import { credentialRecord } from "../helpers/launch-handoff.ts";

const launch = createLaunchHandoff();
const { marker, credentialHead: head } = launch;
const digest = "1".repeat(64);
const bel = "\u0007";
const first = { bytes: 12, digest };

describe("C-PTY-10 scanning a launch's handoff", () => {
  test("removes the records before the marker, and keeps output between them", () => {
    const value = credentialRecord(launch, "fake-value-0");
    const count = `${head}count;2${bel}`;
    expect(scanHandoff(launch, `a${value}b${head}12;${digest}${bel}${count}c${marker}d`)).toEqual({
      output: "abc",
      credentialRecords: [{ bytes: 12, digest: value.slice(-65, -1) }, first],
      expectedCredentialCount: 2,
      afterMarker: "d",
      held: "",
    });
  });

  test("passes plain output, a forged marker and a forged record with another nonce", () => {
    const other = createLaunchHandoff();
    const forged = `${other.credentialHead}12;${digest}${bel}${other.marker}`;
    expect(scanHandoff(launch, `plain ${forged}`)).toEqual({
      output: `plain ${forged}`,
      credentialRecords: [],
      expectedCredentialCount: undefined,
      afterMarker: undefined,
      held: "",
    });
  });

  test("leaves a record after the marker as the CLI's output", () => {
    const after = `${head}12;${digest}${bel}`;
    expect(scanHandoff(launch, `${marker}${after}`).afterMarker).toBe(after);
  });

  test.each([
    ["part of a record's head", head.slice(0, 9)],
    ["part of the marker", marker.slice(0, -1)],
    ["a record's head alone", head],
    ["part of a length", `${head}12`],
    ["a separator", `${head}12;`],
    ["part of a digest", `${head}12;${digest.slice(0, 10)}`],
    ["a whole digest", `${head}12;${digest}`],
    ["part of a count", `${head}cou`],
    ["a count without its BEL", `${head}count;64`],
  ])("holds %s at the end as a record or marker still arriving", (_, held) => {
    expect(scanHandoff(launch, `out${held}`)).toEqual({
      output: "out",
      credentialRecords: [],
      expectedCredentialCount: undefined,
      afterMarker: undefined,
      held,
    });
  });

  test.each([
    ["a length of eight digits", `${head}12345678;${digest}${bel}`],
    ["a length from zero", `${head}012;${digest}${bel}`],
    ["a digest with capitals", `${head}12;${"A".repeat(64)}${bel}`],
    ["a short digest", `${head}12;${"1".repeat(63)}${bel}`],
    ["text after the digest", `${head}12;${digest}x${bel}`],
    ["a count of three digits", `${head}count;100${bel}`],
    ["a count from zero", `${head}count;01${bel}`],
  ])("passes a record head with %s as output, and reads on", (_, text) => {
    expect(scanHandoff(launch, `${text}${head}12;${digest}${bel}${marker}`)).toEqual({
      output: text,
      credentialRecords: [first],
      expectedCredentialCount: undefined,
      afterMarker: "",
      held: "",
    });
  });
});
