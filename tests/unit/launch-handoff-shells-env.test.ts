/**
 * What crosses the real login shell's handoff to the command (PRD §4.2, C-PTY-10): the
 * `DYLD_*` variables a startup file exports, which macOS strips from `/bin/sh`, reach the
 * command, and nothing else of the handoff's own; a function a bash startup file exports does
 * not reach the clean shell. A process a startup file left in the background is not part of the
 * launch: its output can follow the marker.
 */
import { describe, expect, test } from "vitest";
import { shellQuote } from "../../src/core/shell.ts";
import { handoffShells, launchOutput } from "../helpers/login-shell-handoff.ts";

/** The command: print the variables the handoff carries, and any it should not leave. */
const printEnvironment = `${shellQuote(process.execPath)} -e ${shellQuote(
  "const e = process.env; process.stdout.write(JSON.stringify({ exported: e.DYLD_FALLBACK_LIBRARY_PATH, unexported: e.DYLD_NOT_EXPORTED ?? null, left: Object.keys(e).filter((k) => k.startsWith('ELWOOD_DYLD')) }))",
)}`;

describe.each(handoffShells)("C-PTY-10 the real login shell %s", (shell) => {
  test("passes the DYLD_ variables a startup file exports to the command, and only those", async () => {
    const profile = `export DYLD_FALLBACK_LIBRARY_PATH='/opt/elwood "dyld" $HOME'\nDYLD_NOT_EXPORTED=1\nset -u\n`;
    const { output, marker } = await launchOutput(shell, profile, printEnvironment);
    expect(JSON.parse(output.split(marker)[1] ?? "")).toEqual({
      exported: '/opt/elwood "dyld" $HOME',
      unexported: null,
      left: [],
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
