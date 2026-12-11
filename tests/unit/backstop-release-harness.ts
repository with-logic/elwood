/**
 * A backstop release over stand-in adapter evidence, its frames and the holds it judges, shared
 * by the release's unit tests (PRD §5.3, §5.4, C-API-76).
 */
import { afterEach, beforeEach, vi } from "vitest";
import { codexUnconfiguredComposerLateGate } from "../../src/codex/update/repaint.ts";
import {
  type BackstopRelease,
  createBackstopRelease,
} from "../../src/runtime/readiness/backstop-release.ts";
import type { ComposerReadyFacts } from "../../src/runtime/readiness/initial-ready.ts";

export const idle = {
  composer_visible: false,
  working_visible: false,
  blocking_prompt_visible: false,
} as const satisfies ComposerReadyFacts;
export const dialog = { ...idle, blocking_prompt_visible: true };
export const screen = { text: "a screen no rule recognizes", cols: 80 };
export const readyScreen = { text: "a verified composer", cols: 80 };
export const lateGate = { text: "a boot composer", cols: 80 };
export const listed = { text: "a listed screen", cols: 80 };
export const ownWait = { text: "its own footer", cols: 80 };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * A release whose backstop has not fallen, judging its first frame now; by default its launch
 * shell has handed off, so the late gate counts from that frame.
 */
export function unarmedRelease(
  backstopMs = 20_000,
  onRejudge = () => {},
  paintedAfterHandoff = () => true,
  forgetStagedEcho = () => {},
  withoutStagedEcho = (text: string) => text,
  stopPaintTracking = () => {},
) {
  const gate = createBackstopRelease(
    {
      configured: (frame) => frame === readyScreen.text || frame.includes("configured"),
      matchesStartupDenylist: (frame) => frame.includes("listed"),
      ownStartupHold: (frame, cols) => frame.includes("own") && cols === 80,
      preInputScreen: (frame) => frame.includes("banner"),
      // Codex's late gate, over a stand-in screen.
      lateGate: {
        ...codexUnconfiguredComposerLateGate,
        screen: (frame) => frame.includes("boot composer"),
      },
    },
    {
      backstopMs,
      onRejudge,
      paintedAfterHandoff,
      withoutStagedEcho,
      forgetStagedEcho,
      stopPaintTracking,
    },
  );
  gate.judge(idle, false, screen);
  return gate;
}
/** The backstop's timer fires, `backstopMs` after the first frame, and its judge arms the release. */
export function fallen(
  backstopMs = 20_000,
  onRejudge?: () => void,
  paintedAfterHandoff?: () => boolean,
) {
  const gate = unarmedRelease(backstopMs, onRejudge, paintedAfterHandoff);
  vi.advanceTimersByTime(backstopMs);
  gate.arm();
  return gate;
}

/** A named hold: the arguments `judge` takes for a frame that shows it. */
export type Row = readonly [string, ...Parameters<BackstopRelease["judge"]>];
export const holds: readonly Row[] = [
  ["a recognized dialog", dialog, false, screen],
  ["startup automation", idle, true, screen],
  ["a blank frame", idle, false, { text: " \n ", cols: 80 }],
  ["a listed screen", idle, false, listed],
  ["an adapter's own wait", idle, false, ownWait],
  ["a pre-input screen", idle, false, { text: "a banner", cols: 80 }],
  ["a late gate's screen", idle, false, lateGate],
];
