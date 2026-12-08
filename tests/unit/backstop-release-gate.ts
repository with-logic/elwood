/**
 * A backstop release over stand-in adapter evidence, its frames and the holds it judges, shared
 * by the release's unit tests (PRD §5.3, §5.4, C-API-76).
 */
import { afterEach, beforeEach, vi } from "vitest";
import { createBackstopRelease } from "../../src/runtime/readiness/backstop-release.ts";

export const idle = {
  composer_visible: false,
  working_visible: false,
  blocking_prompt_visible: false,
} as const;
export const dialog = { ...idle, blocking_prompt_visible: true };
export const screen = { text: "a screen no rule recognizes", cols: 80 };
export const lateGate = { text: "a boot composer", cols: 80 };
export const refused = { text: "a refused screen", cols: 80 };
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
export function unarmedRelease(backstopMs = 20_000, onRejudge = () => {}, handedOff = () => true) {
  const gate = createBackstopRelease(
    {
      configured: (frame) => frame.includes("configured"),
      refusedStartupScreen: (frame) => frame.includes("refused"),
      ownStartupHold: (frame, cols) => frame.includes("own") && cols === 80,
      preInputScreen: (frame) => frame.includes("banner"),
      lateGateScreen: (frame) => frame.includes("boot composer"),
    },
    { backstopMs, lateGateMs: 60_000, onRejudge, handedOff },
  );
  gate.judge(idle, false, screen);
  return gate;
}
/** The backstop's timer fires, `backstopMs` after the first frame, and its judge arms the release. */
export function fallen(backstopMs = 20_000, onRejudge?: () => void, handedOff?: () => boolean) {
  const gate = unarmedRelease(backstopMs, onRejudge, handedOff);
  vi.advanceTimersByTime(backstopMs);
  gate.arm();
  return gate;
}

type Facts = {
  readonly composer_visible: boolean;
  readonly working_visible: boolean;
  readonly blocking_prompt_visible: boolean;
};
export type Row = readonly [
  string,
  Facts,
  boolean,
  { readonly text: string; readonly cols: number },
];
export const holds: readonly Row[] = [
  ["a recognized dialog", dialog, false, screen],
  ["startup automation", idle, true, screen],
  ["a blank frame", idle, false, { text: " \n ", cols: 80 }],
  ["a refused screen", idle, false, refused],
  ["an adapter's own wait", idle, false, ownWait],
  ["a pre-input screen", idle, false, { text: "a banner", cols: 80 }],
  ["a late gate's screen", idle, false, lateGate],
];
