/**
 * After the backstop's release and until the CLI shows work or its configured composer: the
 * holds that keep input back, a listed screen's block, the release taken again, and the
 * configured-composer check read once per frame (C-API-76).
 */
import { expect, test, vi } from "vitest";
import { createReadinessGate } from "../../src/runtime/session/readiness.ts";
import { noStartupScreens } from "../helpers/startup-screens.ts";
import { handedOffTerminal } from "../helpers/terminal-pty.ts";
import {
  dialog,
  fallen,
  holds,
  idle,
  lateGate,
  listed,
  ownWait,
  screen,
  unarmedRelease,
} from "./backstop-release-harness.ts";

test.each(holds)("C-API-76 after the release %s holds input again", (_, facts, auto, frame) => {
  const gate = fallen();
  gate.judge(idle, false, screen);
  expect(gate.holdsInput()).toBe(false);
  gate.judge(facts, auto, frame);
  expect(gate.holdsInput()).toBe(true);
  gate.judge(idle, false, screen);
  expect(gate.holdsInput()).toBe(false);
});

test("C-API-76 after the release a listed screen blocks through held frames to one without", () => {
  const gate = fallen();
  gate.judge(idle, false, screen);
  expect(gate.judge(idle, false, listed)).toBe(false);
  expect(gate.blocked()).toBe(true);
  expect(gate.judge(idle, false, ownWait)).toBe(false);
  expect([gate.blocked(), gate.holdsInput()]).toEqual([true, true]);
  expect(gate.judge(idle, false, screen)).toBe(true);
  expect([gate.blocked(), gate.holdsInput()]).toEqual([false, false]);
  expect(gate.judge(idle, false, screen)).toBe(false);
});

test("C-API-76 after the release a blocking frame, not a quiet hold, gets the release again", () => {
  const gate = fallen();
  gate.judge(idle, false, screen);
  gate.judge(idle, false, { text: "", cols: 80 });
  expect(gate.judge(idle, false, screen)).toBe(false);
  gate.judge(dialog, false, screen);
  expect(gate.blocked()).toBe(false);
  expect(gate.judge(idle, false, screen)).toBe(true);
});

test("C-API-76 after the release a late gate's screen holds until the late gate passes", () => {
  const onRejudge = vi.fn();
  const gate = fallen(20_000, onRejudge);
  gate.judge(idle, false, screen);
  gate.judge(idle, false, lateGate);
  expect(gate.holdsInput()).toBe(true);
  vi.advanceTimersByTime(40_000);
  expect(onRejudge).toHaveBeenCalledOnce();
  gate.judge(idle, false, lateGate);
  expect(gate.holdsInput()).toBe(false);
});

test.each([
  // Work clears a block on its own; a composer holding the draft may not, so it takes it once.
  ["visible work", { ...idle, working_visible: true }, screen, false],
  ["the configured composer", idle, { text: "the configured composer" }, true],
])("C-API-76 %s, the input target, ends the release's ownership of every hold", (_, facts, frame, takes) => {
  const gate = fallen();
  gate.judge(idle, false, screen);
  gate.judge(idle, false, listed);
  expect(gate.judge(facts, false, frame)).toBe(takes);
  expect(gate.statusCause("blocking_prompt_cleared")).toBe(
    takes ? "the readiness backstop released held input" : undefined,
  );
  expect(gate.statusCause("blocking_prompt_cleared")).toBeUndefined();
  expect([gate.blocked(), gate.holdsInput()]).toEqual([false, false]);
  expect(gate.judge(idle, false, listed)).toBe(false);
  expect([gate.blocked(), gate.holdsInput()]).toEqual([false, false]);
  expect(gate.judge(idle, false, screen)).toBe(false);
});

test("C-API-76 the release drops its copy of the staged input once it judges no echo", () => {
  const forget = vi.fn();
  const gate = unarmedRelease(20_000, undefined, undefined, forget);
  vi.advanceTimersByTime(20_000);
  gate.arm();
  gate.judge(idle, false, screen);
  expect(forget).not.toHaveBeenCalled();
  gate.judge(idle, false, { text: "the configured composer", cols: 80 });
  expect(forget).toHaveBeenCalledOnce();
  gate.cancel();
  expect(forget).toHaveBeenCalledTimes(2);
});

test("C-API-76 the release reads the staged input's echo only on a frame with a listed phrase", () => {
  // Elwood's own echo, which a listed phrase in the message would be.
  const withoutStagedEcho = vi.fn((text: string) => text.replace("listed draft", ""));
  const gate = unarmedRelease(20_000, undefined, undefined, undefined, withoutStagedEcho);
  vi.advanceTimersByTime(20_000);
  gate.arm();
  expect(gate.judge(idle, false, screen)).toBe(true);
  expect(withoutStagedEcho).not.toHaveBeenCalled();
  // Its own echo quoting a listed phrase does not hold the Enter.
  expect(gate.judge(idle, false, { text: "› listed draft", cols: 80 })).toBe(false);
  expect(withoutStagedEcho).toHaveBeenCalledOnce();
  expect(gate.holdsInput()).toBe(false);
});

test.each([
  ["readiness without the release stops", false, 1],
  ["the release's own readiness keeps", true, 0],
] as const)("C-API-76 %s reading the handoff's paint", (_, release, stops) => {
  const stop = vi.fn();
  const gate = unarmedRelease(20_000, undefined, undefined, undefined, undefined, stop);
  if (release) {
    vi.advanceTimersByTime(20_000);
    gate.arm();
    expect(gate.judge(idle, false, screen)).toBe(true);
  }
  // The release judges the frames after its own readiness, so it still reads the handoff.
  gate.readied();
  expect(stop).toHaveBeenCalledTimes(stops);
});

const idleFacts = {
  composer_visible: true,
  working_visible: false,
  blocking_prompt_visible: false,
};
/** One PTY frame, in the order the session's frame observer asks the gate (frames.ts). */
function observe(gate: ReturnType<typeof createReadinessGate>, text: string) {
  gate.releaseAtBackstop(idleFacts, false, { text, cols: 80 });
  gate.observeFrameHold(idleFacts, false, text, 80);
  gate.observeReadinessFrame(idleFacts, false, text, 80);
}

test("C-API-76 after the release the configured composer is read once per frame", async () => {
  // The terminal renders on real timers; the gate's own run on fake ones.
  vi.useRealTimers();
  const terminal = await handedOffTerminal();
  vi.useFakeTimers();
  const configured = vi.fn((_frame: string, _cols?: number) => false);
  const gate = createReadinessGate(() => {}, false, {
    ...noStartupScreens,
    configured,
    backstopMs: 10_000,
    onBackstop: () => {},
  });
  gate.bindTerminal(terminal);
  observe(gate, "a screen no rule recognizes");
  gate.ready.armDeadline();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(gate.releaseAtBackstop(idleFacts, false, { text: "a screen", cols: 80 })).toBe(true);
  configured.mockClear();
  observe(gate, "the first frame after the release");
  expect(configured).toHaveBeenCalledOnce();
  observe(gate, "the second frame after the release");
  expect(configured).toHaveBeenCalledTimes(2);
  gate.ready.cancel();
  vi.useRealTimers();
  terminal.dispose();
});

test("C-API-28 an input-loop release keeps adapter holds without taking ownership of the backstop", () => {
  const gate = unarmedRelease();
  gate.protectInputLoopWrites();
  gate.readied();
  gate.callerInput();
  // This frame looks configured, but the adapter identifies an open picker in front of it.
  gate.judge(idle, false, { text: "configured picker" });
  expect(gate.holdsInput()).toBe(true);
  expect([gate.armed(), gate.released(), gate.ownsFrame()]).toEqual([false, false, false]);
  expect(gate.statusCause("initial_ready")).toBeUndefined();
  expect(gate.judge(idle, false, { text: "configured" })).toBe(false);
  expect(gate.holdsInput()).toBe(false);
  gate.judge(idle, false, listed);
  expect(gate.holdsInput()).toBe(false);
});
