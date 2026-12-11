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
  readyScreen,
  screen,
  unarmedRelease,
} from "./backstop-release-harness.ts";

test("C-API-76 nothing is released before the backstop falls", () => {
  const gate = unarmedRelease();
  expect(gate.judge(idle, false, screen)).toBe(false);
  expect(gate.released()).toBe(false);
});

test.each<Row>([
  ...holds,
  ["visible work", { ...idle, working_visible: true }, false, screen],
])("C-API-76 %s holds the release", (_, facts, automation, frame) => {
  const gate = fallen();
  expect(gate.judge(facts, automation, frame)).toBe(false);
  expect(gate.judge(idle, false, readyScreen)).toBe(true);
});

test("C-API-76 a late gate still needs composer evidence after its delay", () => {
  const onRejudge = vi.fn();
  const gate = unarmedRelease(20_000, onRejudge);
  // The backstop's timer fired at 20 seconds and a render deferred its judge by 25 more; the
  // late gate still counts from the first frame.
  vi.advanceTimersByTime(45_000);
  gate.arm();
  vi.advanceTimersByTime(14_999);
  expect(gate.judge(idle, false, lateGate)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(onRejudge).toHaveBeenCalledOnce();
  expect(gate.judge(idle, false, lateGate)).toBe(false);
  expect(gate.judge(idle, false, readyScreen)).toBe(true);
});

test("C-API-76 C-PTY-10 the late gate counts from the CLI's first frame after the handoff", () => {
  const onRejudge = vi.fn();
  let paintedAfterHandoff = false;
  const gate = unarmedRelease(60_000, onRejudge, () => paintedAfterHandoff);
  // A login profile ran for 40 seconds before the launch shell handed off to the CLI.
  vi.advanceTimersByTime(40_000);
  gate.judge(idle, false, screen);
  paintedAfterHandoff = true;
  gate.judge(idle, false, lateGate);
  vi.advanceTimersByTime(20_000);
  gate.arm();
  expect(gate.judge(idle, false, lateGate)).toBe(false);
  vi.advanceTimersByTime(39_999);
  expect(onRejudge).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(onRejudge).toHaveBeenCalledOnce();
  expect(gate.judge(idle, false, lateGate)).toBe(false);
  expect(gate.judge(idle, false, readyScreen)).toBe(true);
});

test("C-API-76 a late gate that passes before the backstop's judge arms waits for it", () => {
  const onRejudge = vi.fn();
  const gate = unarmedRelease(20_000, onRejudge);
  // A render deferred the backstop's judge past the late gate, which has no frame to judge.
  vi.advanceTimersByTime(60_000);
  expect(onRejudge).not.toHaveBeenCalled();
  gate.arm();
  expect(gate.judge(idle, false, lateGate)).toBe(false);
  expect(gate.judge(idle, false, readyScreen)).toBe(true);
});

test("C-PTY-10 no frame before the launch shell's handoff takes it", () => {
  let paintedAfterHandoff = false;
  const gate = fallen(20_000, undefined, () => paintedAfterHandoff);
  expect(gate.judge(idle, false, screen)).toBe(false);
  expect(gate.released()).toBe(false);
  paintedAfterHandoff = true;
  expect(gate.judge(idle, false, readyScreen)).toBe(true);
});

test("C-API-76 a readiness without the release ends it: no frame or caller key re-arms it", () => {
  const onRejudge = vi.fn();
  const gate = unarmedRelease(20_000, onRejudge);
  gate.callerInput();
  gate.readied();
  gate.callerInput();
  vi.advanceTimersByTime(120_000);
  expect(onRejudge).not.toHaveBeenCalled();
  gate.arm();
  expect(gate.judge(idle, false, screen)).toBe(false);
});

test("C-API-76 the readiness the release brought keeps its late gate for the frames after it", () => {
  const onRejudge = vi.fn();
  const gate = fallen(20_000, onRejudge);
  expect(gate.judge(idle, false, readyScreen)).toBe(true);
  gate.readied();
  gate.judge(idle, false, lateGate);
  expect(gate.holdsInput()).toBe(true);
  vi.advanceTimersByTime(40_000);
  expect(onRejudge).toHaveBeenCalledOnce();
  gate.judge(idle, false, lateGate);
  expect(gate.holdsInput()).toBe(false);
});

test("C-API-76 a boot composer remains held when the backstop is at the late gate", () => {
  expect(fallen(60_000).judge(idle, false, lateGate)).toBe(false);
});

test("C-API-76 the release falls once, and caller input after it re-arms nothing", () => {
  const onRejudge = vi.fn();
  const gate = fallen(60_000, onRejudge);
  expect(gate.judge(idle, false, ownWait)).toBe(false);
  expect(gate.judge(idle, false, readyScreen)).toBe(true);
  expect(gate.released()).toBe(true);
  expect(gate.judge(idle, false, screen)).toBe(false);
  gate.callerInput();
  vi.advanceTimersByTime(120_000);
  expect(onRejudge).not.toHaveBeenCalled();
});

test("C-API-76 raw caller input before the backstop defers it to a backstop after the key", () => {
  const onRejudge = vi.fn();
  const gate = unarmedRelease(20_000, onRejudge);
  vi.advanceTimersByTime(15_000);
  gate.callerInput();
  vi.advanceTimersByTime(5_000);
  gate.arm();
  expect(gate.judge(idle, false, screen)).toBe(false);
  vi.advanceTimersByTime(14_999);
  expect(gate.judge(idle, false, screen)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(onRejudge).toHaveBeenCalledOnce();
  expect(gate.judge(idle, false, readyScreen)).toBe(true);
});

test("C-API-76 raw caller input after the backstop re-arms it a backstop after the last key", () => {
  const onRejudge = vi.fn();
  const gate = unarmedRelease(60_000, onRejudge);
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
  expect(gate.judge(idle, false, readyScreen)).toBe(true);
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
  gate.judge(idle, false, readyScreen);
  expect(gate.statusCause("initial_ready")).toBe(
    "a verified composer appeared after the readiness backstop",
  );
  expect(gate.statusCause("blocking_prompt_cleared")).toBe(
    "a verified composer appeared after the readiness backstop",
  );
  expect(gate.statusCause("rendered_turn_started")).toBeUndefined();
});

test("C-API-76 a gate without adapter evidence releases nothing and names no cause", () => {
  const gate = createReadinessGate(() => {}, false);
  gate.callerInput();
  expect(gate.releaseAtBackstop(idle, false, screen)).toBe(false);
  expect(gate.listedBlockAfterRelease()).toBe(false);
  expect(gate.holdsWrites(true)).toBe(false);
  expect(gate.statusCause("initial_ready")).toBeUndefined();
});
