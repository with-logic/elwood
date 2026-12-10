/**
 * Output before the launch's handoff marker that leaves an OSC or DCS string open keeps the
 * terminal reading the CLI's first output as that string, so the handoff counts no paint until
 * the string ends, as the terminal draws none (PRD §4.2, C-PTY-10, C-API-76).
 */
import xtermHeadless from "@xterm/headless";
import { expect, test } from "vitest";
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import { LaunchHandoffFilter } from "../../src/terminal/launch/handoff.ts";

const launch = createLaunchHandoff();
const { marker } = launch;

/** What a terminal draws on its first row from `output`, written as it is. */
async function drawn(output: string): Promise<string> {
  const xterm = new xtermHeadless.Terminal({ cols: 40, rows: 4, allowProposedApi: true });
  await new Promise<void>((resolve) => xterm.write(output, resolve));
  const row = xterm.buffer.active.getLine(0)?.translateToString(true) ?? "";
  xterm.dispose();
  return row;
}

test.each([
  ["an OSC", "\u001b]0;a title left open"],
  ["a DCS", "\u001bPq left open"],
])("C-PTY-10 %s a startup file leaves open holds the handoff's paint until it ends", async (_, open) => {
  const filter = new LaunchHandoffFilter(launch);
  const before = filter.strip(open);
  const atMarker = filter.strip(`${marker}the CLI`);
  // The terminal draws nothing of the CLI's text: it is still inside the string.
  expect(await drawn(before + atMarker)).toBe("");
  expect(filter.paintedAfterHandoff).toBe(false);
  const after = filter.strip("\u001b\\the CLI");
  expect(await drawn(before + atMarker + after)).toBe("the CLI");
  expect(filter.paintedAfterHandoff).toBe(true);
});
