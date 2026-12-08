/**
 * The readiness gate's startup denylist hold: it holds readiness, not writes, from a listed
 * screen until a visible configured composer follows it, matches each frame once, and stops
 * reading frames once readiness fires (PRD §5.3, §5.4, C-ATTN-14).
 */
import { expect, test, vi } from "vitest";
import { createReadinessGate } from "../../src/runtime/session/readiness.ts";
import { noStartupScreens } from "../helpers/startup-screens.ts";

const idle = { composer_visible: true, blocking_prompt_visible: false };

function gateWith(onReady: () => void) {
  const matchesStartupDenylist = vi.fn((frame: string) => frame === "listed screen");
  const gate = createReadinessGate(onReady, false, {
    ...noStartupScreens,
    matchesStartupDenylist,
    configured: (frame) => frame === "configured composer",
    onBackstop: () => {},
  });
  return { gate, matchesStartupDenylist };
}

test("C-ATTN-14 a listed screen holds readiness, not writes, until a configured composer", () => {
  const onReady = vi.fn();
  const { gate } = gateWith(onReady);
  // A write on the configured composer (Claude's `/login`) releases the one-shot write hold.
  gate.observeReadinessFrame(idle, false, "configured composer");
  expect(gate.holdsWrites(false)).toBe(false);
  gate.observeReadinessFrame(idle, false, "listed screen");
  gate.ready.mark();
  expect(onReady).not.toHaveBeenCalled();
  expect(gate.holdsReadiness()).toBe(true);
  expect(gate.holdsWrites(false)).toBe(false);
  gate.observeReadinessFrame(idle, false, "unconfigured composer");
  expect(onReady).not.toHaveBeenCalled();
  // Its footer alone, with no composer drawn, is no configured composer.
  gate.observeReadinessFrame({ ...idle, composer_visible: false }, false, "configured composer");
  expect(onReady).not.toHaveBeenCalled();
  gate.observeReadinessFrame(idle, false, "configured composer");
  expect(onReady).toHaveBeenCalledOnce();
});

test("C-ATTN-14 the gate matches each frame once, and no frame while a listed screen holds", () => {
  const { gate, matchesStartupDenylist } = gateWith(() => {});
  // The frame observer reads each frame twice before readiness.
  gate.observeFrameHold(idle, false, "unconfigured composer");
  gate.observeReadinessFrame(idle, false, "unconfigured composer");
  gate.observeFrameHold(idle, false, "listed screen");
  gate.observeReadinessFrame(idle, false, "listed screen");
  gate.observeReadinessFrame(idle, false, "another unconfigured composer");
  expect(matchesStartupDenylist.mock.calls).toEqual([["unconfigured composer"], ["listed screen"]]);
  expect(gate.holdsReadiness()).toBe(true);
});

test("C-ATTN-14 a listed screen recognized as a dialog holds as that dialog does", () => {
  const onReady = vi.fn();
  const { gate } = gateWith(onReady);
  gate.observeReadinessFrame({ ...idle, blocking_prompt_visible: true }, false, "listed screen");
  gate.ready.mark();
  expect(onReady).not.toHaveBeenCalled();
  // C-API-28's dialog hold ends on a nonblocking idle composer (C-TRUST-01).
  gate.observeReadinessFrame(idle, false, "unconfigured composer");
  expect(onReady).toHaveBeenCalledOnce();
});

test("C-ATTN-14 a listed screen startup automation answers holds as that automation does", () => {
  const onReady = vi.fn();
  const { gate } = gateWith(onReady);
  gate.observeReadinessFrame(idle, true, "listed screen");
  gate.ready.mark();
  expect(onReady).not.toHaveBeenCalled();
  gate.observeReadinessFrame(idle, false, "unconfigured composer");
  expect(onReady).toHaveBeenCalledOnce();
});

test("C-ATTN-14 the denylist reads no frame once readiness fires", () => {
  const { gate, matchesStartupDenylist } = gateWith(() => {});
  gate.ready.mark();
  matchesStartupDenylist.mockClear();
  gate.observeReadinessFrame(idle, false, "listed screen");
  expect(matchesStartupDenylist).not.toHaveBeenCalled();
  expect(gate.holdsReadiness()).toBe(false);
});
