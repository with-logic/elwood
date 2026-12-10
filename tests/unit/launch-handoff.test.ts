/**
 * The launch shell's handoff marker (PRD §4.2, C-PTY-10): the real login shell writes its
 * launch's marker on its terminal after the startup files (`launch-handoff-shells.test.ts`);
 * each reader removes it, whole or split across reads; and output before it that writes the
 * marker's OSC with any other nonce, as a startup file could, passes as output. A nonce not a
 * launch's own is refused when it is malformed.
 */
import { describe, expect, test } from "vitest";
import { createLaunchHandoff, registerLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import type { PtyProcess } from "../../src/pty/types.ts";
import { LaunchHandoffFilter, launchHandoffFilter } from "../../src/terminal/launch/handoff.ts";

const launch = createLaunchHandoff();
const { marker } = launch;
/** A PTY no test writes to or reads from, only a key for its launch's marker. */
const idlePty = (): PtyProcess => ({
  pid: 1,
  onData: () => () => {},
  onExit: () => () => {},
  write: () => {},
  resize: () => "resized",
  kill: () => {},
});
/** The marker's OSC with a nonce that is not its launch's, as earlier output could write it. */
const forged = createLaunchHandoff().marker;

describe("C-PTY-10 a launch's handoff", () => {
  test("is random for each launch, and its step writes its own records and marker, then runs the CLI", () => {
    const first = createLaunchHandoff();
    const second = createLaunchHandoff();
    expect(first.marker).not.toBe(second.marker);
    const nonce = first.marker.slice("\u001b]7766;elwood-launch;".length, -1);
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(first.marker).toBe(`\u001b]7766;elwood-launch;${nonce}\u0007`);
    expect(first.credentialHead).toBe(`\u001b]7766;elwood-credential;${nonce};`);
    expect(first.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(first.salt).not.toBe(second.salt);
    const step = first.exec("codex -c 'a=b'");
    expect(step).toContain(first.marker.slice(1, -1));
    expect(step).toMatch(
      /exec \/bin\/sh -p -c '[\s\S]+; exec "\$@"' elwood-launch "\$@" elwood-dyld-end codex -c 'a=b'$/,
    );
  });

  test.each([
    "",
    "0123",
    `${"0".repeat(31)}g`,
    "A".repeat(32),
  ])("refuses a malformed nonce or salt: %j", (malformed) => {
    expect(() => createLaunchHandoff({ nonce: malformed })).toThrow(
      "A launch nonce is 32 lowercase hexadecimal digits.",
    );
    expect(() => createLaunchHandoff({ salt: malformed })).toThrow(
      "A launch salt is 32 lowercase hexadecimal digits.",
    );
  });
});

describe("C-PTY-10 a reader of the PTY's output", () => {
  test("passes the startup files' output and the CLI's, and removes the marker", () => {
    const filter = new LaunchHandoffFilter(launch);
    expect(filter.strip("Continue? [y/N] ")).toBe("Continue? [y/N] ");
    expect(filter.strip(`answer\r\n${marker}`)).toBe("answer\r\n");
    expect(filter.strip("")).toBe("");
    expect(filter.strip("the CLI")).toBe("the CLI");
  });

  test("removes the marker with output on both sides of it in the same read", () => {
    const filter = new LaunchHandoffFilter(launch);
    expect(filter.strip(`profile${marker}the CLI`)).toBe("profilethe CLI");
  });

  test("passes another nonce's marker as output", () => {
    const filter = new LaunchHandoffFilter(launch);
    expect(filter.strip(`${forged}Continue? [y/N] `)).toBe(`${forged}Continue? [y/N] `);
    expect(filter.strip(`${marker}the CLI`)).toBe("the CLI");
  });

  test.each(
    Array.from({ length: marker.length - 1 }, (_, at) => at + 1),
  )("removes a marker split after its first %i characters", (at) => {
    const filter = new LaunchHandoffFilter(launch);
    const first = filter.strip(`profile${marker.slice(0, at)}`);
    expect(first).toBe("profile");
    expect(first + filter.strip(`${marker.slice(at)}the CLI`)).toBe("profilethe CLI");
  });

  test("lets a read's end that only began like the marker through with the next read", () => {
    const filter = new LaunchHandoffFilter(launch);
    expect(filter.strip("profile\u001b]77")).toBe("profile");
    expect(filter.strip("0;title\u0007")).toBe("\u001b]770;title\u0007");
  });

  test("passes output after the marker untouched, even a second marker", () => {
    const filter = new LaunchHandoffFilter(launch);
    filter.strip(`${marker}the CLI`);
    expect(filter.strip(`quoted ${marker}`)).toBe(`quoted ${marker}`);
  });

  test("removes the marker its PTY's launch writes", () => {
    const handoff = createLaunchHandoff();
    const pty = idlePty();
    registerLaunchHandoff(pty, handoff);
    expect(launchHandoffFilter(pty).strip(`profile${handoff.marker}the CLI`)).toBe(
      "profilethe CLI",
    );
  });

  test("of a PTY whose launch writes no marker, or of no PTY, passes everything", () => {
    const output = `profile${forged}the CLI`;
    expect(launchHandoffFilter(idlePty()).strip(output)).toBe(output);
    expect(launchHandoffFilter(undefined).strip(output)).toBe(output);
  });
});
