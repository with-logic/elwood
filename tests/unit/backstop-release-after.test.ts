/**
 * After the backstop's release and until the CLI shows work or its configured composer: the
 * holds that keep input back, a refused screen's block, the release taken again, and the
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
  ownWait,
  refused,
  screen,
} from "./backstop-release-gate.ts";

test.each(holds)("C-API-76 after the release %s holds input again", (_, facts, auto, frame) => {
  const gate = fallen();
  gate.judge(idle, false, screen);
  expect(gate.holdsInput()).toBe(false);
  gate.judge(facts, auto, frame);
  expect(gate.holdsInput()).toBe(true);
  gate.judge(idle, false, screen);
  expect(gate.holdsInput()).toBe(false);
});

test("C-API-76 after the release a refused screen blocks through held frames to one without", () => {
  const gate = fallen();
  gate.judge(idle, false, screen);
  expect(gate.judge(idle, false, refused)).toBe(false);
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

test("C-API-76 after the release a late gate's screen holds until the default backstop", () => {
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
  ["visible work", { ...idle, working_visible: true }, screen],
  ["the configured composer", idle, { text: "the configured composer" }],
])("C-API-76 %s, the input target and no delivery receipt, ends every hold", (_, facts, frame) => {
  const gate = fallen();
  gate.judge(idle, false, screen);
  gate.judge(idle, false, refused);
  expect(gate.judge(facts, false, frame)).toBe(false);
  expect([gate.blocked(), gate.holdsInput()]).toEqual([false, false]);
  expect(gate.judge(idle, false, refused)).toBe(false);
  expect([gate.blocked(), gate.holdsInput()]).toEqual([false, false]);
  expect(gate.judge(idle, false, screen)).toBe(false);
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
