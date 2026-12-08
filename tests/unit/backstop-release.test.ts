/**
 * The backstop's release: which frames hold it, when a late startup gate's screen and raw caller
 * input let it fall, and a refused screen after it until the CLI confirms input (C-API-76).
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createBackstopRelease } from "../../src/runtime/readiness/backstop-release.ts";
import { createReadinessGate } from "../../src/runtime/session/readiness.ts";

const idle = {
  composer_visible: false,
  working_visible: false,
  blocking_prompt_visible: false,
} as const;
const screen = { text: "a screen no rule recognizes", cols: 80 };
const lateGate = { text: "a boot composer", cols: 80 };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function release(backstopMs = 20_000, onArmed = () => {}) {
  return createBackstopRelease(
    {
      configured: (frame) => frame.includes("configured"),
      refusedStartupScreen: (frame) => frame.includes("refused"),
      ownStartupHold: (frame, cols) => frame.includes("own") && cols === 80,
      preInputScreen: (frame) => frame.includes("banner"),
      lateGateScreen: (frame) => frame.includes("boot composer"),
    },
    { backstopMs, lateGateMs: 60_000, onArmed },
  );
}

test("C-API-76 nothing is released before the backstop falls", () => {
  const gate = release();
  expect(gate.tryRelease(idle, false, screen)).toBe(false);
  expect(gate.released()).toBe(false);
});

test.each([
  ["a recognized dialog", { ...idle, blocking_prompt_visible: true }, false, screen],
  ["startup automation", idle, true, screen],
  ["visible work", { ...idle, working_visible: true }, false, screen],
  ["a blank frame", idle, false, { text: " \n ", cols: 80 }],
  ["a refused screen", idle, false, { text: "a refused screen", cols: 80 }],
  ["an adapter's own wait", idle, false, { text: "its own footer", cols: 80 }],
  ["a pre-input screen", idle, false, { text: "a banner", cols: 80 }],
  ["a late gate's screen", idle, false, lateGate],
])("C-API-76 %s holds the release", (_, facts, automation, frame) => {
  const gate = release();
  gate.arm();
  expect(gate.tryRelease(facts, automation, frame)).toBe(false);
  expect(gate.tryRelease(idle, false, screen)).toBe(true);
});

test("C-API-76 a late gate's screen takes the release from the default backstop", () => {
  const onArmed = vi.fn();
  const gate = release(20_000, onArmed);
  gate.arm();
  vi.advanceTimersByTime(39_999);
  expect(gate.tryRelease(idle, false, lateGate)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(onArmed).toHaveBeenCalledOnce();
  expect(gate.tryRelease(idle, false, lateGate)).toBe(true);
});

test("C-API-76 a backstop at or past the default lets a late gate's screen take it at once", () => {
  const gate = release(60_000);
  gate.arm();
  expect(gate.tryRelease(idle, false, lateGate)).toBe(true);
});

test("C-API-76 the release falls once, and stops its timers", () => {
  const onArmed = vi.fn();
  const gate = release(20_000, onArmed);
  gate.arm();
  expect(gate.tryRelease(idle, false, { text: "its own footer" })).toBe(true);
  expect(gate.released()).toBe(true);
  expect(gate.tryRelease(idle, false, screen)).toBe(false);
  gate.callerInput();
  vi.advanceTimersByTime(60_000);
  expect(onArmed).not.toHaveBeenCalled();
});

test("C-API-76 raw caller input before the backstop defers it to a backstop after the key", () => {
  const onArmed = vi.fn();
  const gate = release(20_000, onArmed);
  vi.advanceTimersByTime(15_000);
  gate.callerInput();
  vi.advanceTimersByTime(5_000);
  gate.arm();
  expect(gate.tryRelease(idle, false, screen)).toBe(false);
  vi.advanceTimersByTime(14_999);
  expect(gate.tryRelease(idle, false, screen)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(onArmed).toHaveBeenCalledOnce();
  expect(gate.tryRelease(idle, false, screen)).toBe(true);
});

test("C-API-76 raw caller input after the backstop re-arms it a backstop after the last key", () => {
  const onArmed = vi.fn();
  const gate = release(20_000, onArmed);
  gate.callerInput();
  vi.advanceTimersByTime(20_000);
  expect(onArmed).not.toHaveBeenCalled();
  gate.arm();
  gate.callerInput();
  vi.advanceTimersByTime(10_000);
  gate.callerInput();
  vi.advanceTimersByTime(19_999);
  expect(gate.tryRelease(idle, false, screen)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(onArmed).toHaveBeenCalledOnce();
  expect(gate.tryRelease(idle, false, screen)).toBe(true);
});

test("C-API-76 cancel stops the late gate and re-arm timers", () => {
  const onArmed = vi.fn();
  const gate = release(20_000, onArmed);
  gate.arm();
  gate.callerInput();
  gate.cancel();
  vi.advanceTimersByTime(120_000);
  expect(onArmed).not.toHaveBeenCalled();
});

test.each([
  ["visible work", { ...idle, working_visible: true }, screen],
  ["the configured composer", idle, { text: "the configured composer" }],
])("C-API-76 a refused screen holds after the release until %s", (_, facts, frame) => {
  const gate = release();
  const refused = { text: "a refused screen", cols: 80 };
  expect(gate.refusedAfterRelease(refused)).toBe(false);
  gate.arm();
  gate.tryRelease(idle, false, screen);
  gate.observe(idle, screen);
  expect(gate.refusedAfterRelease(screen)).toBe(false);
  expect(gate.refusedAfterRelease(refused)).toBe(true);
  gate.observe(facts, frame);
  expect(gate.refusedAfterRelease(refused)).toBe(false);
});

test("C-API-76 only the decisions the release brings name it", () => {
  const gate = release();
  expect(gate.statusCause("initial_ready")).toBeUndefined();
  gate.arm();
  gate.tryRelease(idle, false, screen);
  expect(gate.statusCause("initial_ready")).toBe("the readiness backstop released held input");
  expect(gate.statusCause("blocking_prompt_cleared")).toBe(
    "the readiness backstop released held input",
  );
  expect(gate.statusCause("rendered_turn_started")).toBeUndefined();
});

test("C-API-76 after a hold that followed the release, the next frame without one takes it again", () => {
  const gate = release();
  gate.arm();
  gate.tryRelease(idle, false, screen);
  expect(gate.tryRelease(idle, false, screen)).toBe(false);
  gate.observe({ ...idle, blocking_prompt_visible: true }, { text: "a dialog" });
  expect(gate.tryRelease({ ...idle, blocking_prompt_visible: true }, false, screen)).toBe(false);
  expect(gate.tryRelease(idle, false, screen)).toBe(true);
  expect(gate.tryRelease(idle, false, screen)).toBe(false);
  gate.observe({ ...idle, working_visible: true }, screen);
  gate.observe({ ...idle, blocking_prompt_visible: true }, { text: "a dialog" });
  expect(gate.tryRelease(idle, false, screen)).toBe(false);
});

test("C-API-76 a gate without adapter evidence releases nothing and names no cause", () => {
  const gate = createReadinessGate(() => {}, false);
  gate.callerInput();
  expect(gate.releaseAtBackstop(idle, false, screen)).toBe(false);
  expect(gate.refusedAfterRelease(screen)).toBe(false);
  expect(gate.statusCause("initial_ready")).toBeUndefined();
});
