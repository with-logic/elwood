/**
 * The backstop's release: which frames hold it, when a late startup gate's screen and raw caller
 * input let it fall, and the status decisions that name it (C-API-76).
 */
import { expect, test, vi } from "vitest";
import { createReadinessGate } from "../../src/runtime/session/readiness.ts";
import {
  fallen,
  holds,
  idle,
  lateGate,
  ownWait,
  type Row,
  release,
  screen,
} from "./backstop-release-gate.ts";

test("C-API-76 nothing is released before the backstop falls", () => {
  const gate = release();
  expect(gate.judge(idle, false, screen)).toBe(false);
  expect(gate.released()).toBe(false);
});

test.each<Row>([
  ...holds,
  ["visible work", { ...idle, working_visible: true }, false, screen],
])("C-API-76 %s holds the release", (_, facts, automation, frame) => {
  const gate = fallen();
  expect(gate.judge(facts, automation, frame)).toBe(false);
  expect(gate.judge(idle, false, screen)).toBe(true);
});

test("C-API-76 a late gate's screen takes it the default backstop after the first frame", () => {
  const onRejudge = vi.fn();
  const gate = release(20_000, onRejudge);
  gate.fell();
  // A render deferred the backstop's judge by 25 seconds; the late gate still counts from 20.
  vi.advanceTimersByTime(25_000);
  gate.arm();
  vi.advanceTimersByTime(14_999);
  expect(gate.judge(idle, false, lateGate)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(onRejudge).toHaveBeenCalledOnce();
  expect(gate.judge(idle, false, lateGate)).toBe(true);
});

test("C-API-76 a backstop at or past the default lets a late gate's screen take it at once", () => {
  expect(fallen(60_000).judge(idle, false, lateGate)).toBe(true);
});

test("C-API-76 the release falls once, and caller input after it re-arms nothing", () => {
  const onRejudge = vi.fn();
  const gate = fallen(60_000, onRejudge);
  expect(gate.judge(idle, false, ownWait)).toBe(false);
  expect(gate.judge(idle, false, screen)).toBe(true);
  expect(gate.released()).toBe(true);
  expect(gate.judge(idle, false, screen)).toBe(false);
  gate.callerInput();
  vi.advanceTimersByTime(120_000);
  expect(onRejudge).not.toHaveBeenCalled();
});

test("C-API-76 raw caller input before the backstop defers it to a backstop after the key", () => {
  const onRejudge = vi.fn();
  const gate = release(20_000, onRejudge);
  vi.advanceTimersByTime(15_000);
  gate.callerInput();
  vi.advanceTimersByTime(5_000);
  gate.arm();
  expect(gate.judge(idle, false, screen)).toBe(false);
  vi.advanceTimersByTime(14_999);
  expect(gate.judge(idle, false, screen)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(onRejudge).toHaveBeenCalledOnce();
  expect(gate.judge(idle, false, screen)).toBe(true);
});

test("C-API-76 raw caller input after the backstop re-arms it a backstop after the last key", () => {
  const onRejudge = vi.fn();
  const gate = release(60_000, onRejudge);
  gate.callerInput();
  vi.advanceTimersByTime(60_000);
  expect(onRejudge).not.toHaveBeenCalled();
  gate.arm();
  gate.callerInput();
  vi.advanceTimersByTime(10_000);
  gate.callerInput();
  vi.advanceTimersByTime(59_999);
  expect(gate.judge(idle, false, screen)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(onRejudge).toHaveBeenCalledOnce();
  expect(gate.judge(idle, false, screen)).toBe(true);
});

test("C-API-76 cancel stops the late gate and re-arm timers", () => {
  const onRejudge = vi.fn();
  const gate = fallen(20_000, onRejudge);
  gate.callerInput();
  gate.cancel();
  vi.advanceTimersByTime(120_000);
  expect(onRejudge).not.toHaveBeenCalled();
});

test("C-API-76 only the decisions the release brings name it", () => {
  const gate = fallen();
  expect(gate.statusCause("initial_ready")).toBeUndefined();
  gate.judge(idle, false, screen);
  expect(gate.statusCause("initial_ready")).toBe("the readiness backstop released held input");
  expect(gate.statusCause("blocking_prompt_cleared")).toBe(
    "the readiness backstop released held input",
  );
  expect(gate.statusCause("rendered_turn_started")).toBeUndefined();
});

test("C-API-76 a gate without adapter evidence releases nothing and names no cause", () => {
  const gate = createReadinessGate(() => {}, false);
  gate.callerInput();
  expect(gate.releaseAtBackstop(idle, false, screen)).toBe(false);
  expect(gate.blockedAfterRelease()).toBe(false);
  expect(gate.holdsWrites(true)).toBe(false);
  expect(gate.statusCause("initial_ready")).toBeUndefined();
});
