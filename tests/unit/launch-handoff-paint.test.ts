/**
 * The terminal's reader learns the launch's handoff only from visible text after the marker
 * (PRD §4.2, C-PTY-10, C-API-76): control sequences alone, or a marker with another nonce, are
 * no handoff, and the handoff is recorded on the terminal model the reader draws.
 */
import { describe, expect, test, vi } from "vitest";
import { createLaunchHandoff, registerLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import type { PtyProcess } from "../../src/pty/types.ts";
import {
  LaunchHandoffFilter,
  launchHandoffFilter,
  paintedAfterLaunchHandoff,
  stopLaunchPaintTracking,
  trackLaunchHandoff,
} from "../../src/terminal/launch/handoff.ts";
import { PtyPaint } from "../../src/terminal/pty-paint.ts";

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

describe("C-PTY-10 C-API-76 the terminal's reader", () => {
  test("hands off on visible text after the marker, not on the marker or an empty read", () => {
    const filter = new LaunchHandoffFilter(launch);
    filter.strip("Continue? [y/N] ");
    expect(filter.paintedAfterHandoff).toBe(false);
    filter.strip(`answer\r\n${marker}`);
    expect(filter.paintedAfterHandoff).toBe(false);
    filter.strip("");
    expect(filter.paintedAfterHandoff).toBe(false);
    filter.strip("the CLI");
    expect(filter.paintedAfterHandoff).toBe(true);
  });

  test("hands off only on visible text after the marker, not on control sequences alone", () => {
    const filter = new LaunchHandoffFilter(launch);
    // The CLI hides the cursor, clears the screen and opens a title before it paints.
    filter.strip(`profile${marker}\u001b[?25l\u001b[2J\u001b]0;tit`);
    expect(filter.paintedAfterHandoff).toBe(false);
    // The rest of the title is inside its OSC, so it paints nothing; a line feed is no glyph.
    filter.strip("le\u0007\r\n");
    expect(filter.paintedAfterHandoff).toBe(false);
    filter.strip("\u001b[1;1H>_ OpenAI Codex");
    expect(filter.paintedAfterHandoff).toBe(true);
  });

  test("hands off on output after the marker in the same read, or split across reads", () => {
    const same = new LaunchHandoffFilter(launch);
    same.strip(`profile${marker}the CLI`);
    expect(same.paintedAfterHandoff).toBe(true);
    const split = new LaunchHandoffFilter(launch);
    split.strip(`profile${marker.slice(0, 9)}`);
    split.strip(`${marker.slice(9)}the CLI`);
    expect(split.paintedAfterHandoff).toBe(true);
  });

  test("takes no other nonce's marker, or a read's end that only began like it, for its own", () => {
    const filter = new LaunchHandoffFilter(launch);
    filter.strip(`${forged}Continue? [y/N] `);
    filter.strip("profile\u001b]77");
    filter.strip("0;title\u0007");
    expect(filter.paintedAfterHandoff).toBe(false);
    filter.strip(`${marker}the CLI`);
    expect(filter.paintedAfterHandoff).toBe(true);
  });

  test("of a PTY whose launch writes no marker, or of no PTY, never hands off", () => {
    const filter = launchHandoffFilter(idlePty());
    filter.strip(`profile${forged}the CLI`);
    expect(filter.paintedAfterHandoff).toBe(false);
    expect(launchHandoffFilter(undefined).paintedAfterHandoff).toBe(false);
  });

  test("stops reading output for paint once told, and still removes the marker", () => {
    const observe = vi.spyOn(PtyPaint.prototype, "observe");
    const filter = new LaunchHandoffFilter(launch);
    filter.strip("profile");
    expect(observe).toHaveBeenCalledOnce();
    filter.stopTrackingPaint();
    // Before the marker, at it, and after it.
    expect(filter.strip("still the profile")).toBe("still the profile");
    expect(filter.strip(`more profile${marker}the CLI`)).toBe("more profilethe CLI");
    filter.strip("more of the CLI");
    expect(observe).toHaveBeenCalledOnce();
    expect(filter.paintedAfterHandoff).toBe(false);
    observe.mockRestore();
  });

  test("records the handoff on the terminal model it draws, for the launch's own marker", () => {
    const handoff = createLaunchHandoff();
    const pty = idlePty();
    registerLaunchHandoff(pty, handoff);
    const terminalModel = {};
    const filter = trackLaunchHandoff(terminalModel, pty);
    expect(paintedAfterLaunchHandoff(terminalModel)).toBe(false);
    filter.strip(`${handoff.marker}the CLI`);
    expect(paintedAfterLaunchHandoff(terminalModel)).toBe(true);
    expect(paintedAfterLaunchHandoff({})).toBe(false);
    // Readiness stops the reading through the model; a model with no PTY has none to stop.
    const stop = vi.spyOn(filter, "stopTrackingPaint");
    stopLaunchPaintTracking(terminalModel);
    stopLaunchPaintTracking({});
    expect(stop).toHaveBeenCalledOnce();
  });
});
