/**
 * What crosses the real login shell's handoff to the command (PRD §4.2, C-PTY-10): the
 * `DYLD_*` variables a startup file exports, which macOS strips from `/bin/sh`, reach the
 * command, even with no `sed` on its `PATH`, and every other variable it exported arrives
 * unchanged; a function a bash startup file exports does
 * not reach the clean shell. A process a startup file left in the background is not part of the
 * launch: its output can follow the marker.
 */
import { describe, expect, test } from "vitest";
import { shellQuote } from "../../src/core/shell.ts";
import { handoffShells, launchOutput } from "../helpers/login-shell-handoff.ts";

/** The command: print the variables the handoff carries, and one of the caller's it must not touch. */
const printEnvironment = `${shellQuote(process.execPath)} -e ${shellQuote(
  "const e = process.env; process.stdout.write(JSON.stringify({ exported: e.DYLD_FALLBACK_LIBRARY_PATH, unexported: e.DYLD_NOT_EXPORTED ?? null, caller: e.ELWOOD_DYLD ?? null }))",
)}`;

describe.each(handoffShells)("C-PTY-10 the real login shell %s", (shell) => {
  test("passes the DYLD_ variables a startup file exports to the command, and only those", async () => {
    // No `sed` on the startup files' PATH, and a variable of the caller's that an earlier
    // forwarding used as its own.
    const profile = `export DYLD_FALLBACK_LIBRARY_PATH='/opt/elwood "dyld" $HOME'\nDYLD_NOT_EXPORTED=1\nexport ELWOOD_DYLD="the caller's"\nPATH=/nonexistent\nset -u\n`;
    const { output, marker } = await launchOutput(shell, profile, printEnvironment);
    expect(JSON.parse(output.split(marker)[1] ?? "")).toEqual({
      exported: '/opt/elwood "dyld" $HOME',
      unexported: null,
      caller: "the caller's",
    });
  });

  test("leaves a startup file's background job running: its output can follow the marker", async () => {
    // The job writes once the launch has become the command, the login shell's PID ($$).
    const profile =
      "( until case \"$(ps -o comm= -p $$)\" in *sleep) true;; *) false;; esac; do sleep 0.05; done; printf '[background job]' ) &\n";
    const { output, marker } = await launchOutput(shell, profile, "sleep 1");
    expect(output.split(marker)[1]).toContain("[background job]");
  });
});

test.skipIf(!handoffShells.includes("/bin/bash"))(
  "C-PTY-10 a printf function a bash startup file exports does not reach the clean shell",
  async () => {
    const profile = "printf() { echo -n hijacked; }\nexport -f printf\n";
    const { output, marker } = await launchOutput("/bin/bash", profile, "echo -n the CLI");
    expect(output.split(marker)).toEqual([expect.anything(), "the CLI"]);
  },
);
