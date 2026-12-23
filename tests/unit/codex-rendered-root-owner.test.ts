/** A verified root earns rendered completion from its own fresh work (PRD §7A.3, C-TURN-04). */
import { expect, test } from "vitest";
import type { ScreenFacts } from "../../src/core/screen-facts.ts";
import { TurnStateWatcher } from "../../src/core/turn-state.ts";

const idle: ScreenFacts = {
  blocking_prompt_visible: false,
  composer_visible: true,
  interrupt_complete_visible: false,
  resume_loading_visible: false,
  working_visible: false,
};
const working = { ...idle, working_visible: true };
const interrupted = { ...idle, interrupt_complete_visible: true };

test("C-TURN-04 old working output and a busy modal cannot establish the new root's working frame", () => {
  const watcher = new TurnStateWatcher();
  watcher.arm();
  expect(watcher.observe(working)).toBe("started");

  let receivedAfterRoot = false;
  watcher.verifiedRootStarted("successor", () => receivedAfterRoot);
  expect(watcher.observe(working)).toBeUndefined();
  receivedAfterRoot = true;
  expect(watcher.observe({ ...working, blocking_prompt_visible: true })).toBeUndefined();
  expect(watcher.observe(interrupted)).toBeUndefined();
  expect(watcher.observe(working)).toBe("started");
  expect(watcher.observe(idle)).toBe("ended");
});

test("C-TURN-04 a physical submission does not replace a root's pending native paint fence", () => {
  const watcher = new TurnStateWatcher();
  watcher.arm();
  let nativePaint = false;
  watcher.verifiedRootStarted("active-root", () => nativePaint);
  watcher.submitted(() => true, false);
  expect(watcher.observe(interrupted)).toBeUndefined();
  expect(watcher.observe(working)).toBeUndefined();
  nativePaint = true;
  expect(watcher.observe(working)).toBe("started");
  expect(watcher.observe(interrupted)).toBe("ended");
});

test("C-TURN-04 a screen-only submission can still end on a fresh interrupt banner", () => {
  const watcher = new TurnStateWatcher();
  watcher.arm();
  watcher.submitted(() => true, false);
  expect(watcher.observe(interrupted)).toBe("ended");
});

test("C-TURN-04 working dialog clearance obeys the root's paint fence", () => {
  const watcher = new TurnStateWatcher();
  watcher.arm();
  let nativePaint = false;
  watcher.verifiedRootStarted("active-root", () => nativePaint);

  watcher.adoptWorkingClearance(working);
  expect(watcher.observe(idle)).toBeUndefined();
  nativePaint = true;
  watcher.adoptWorkingClearance(working);
  expect(watcher.observe(idle)).toBe("ended");
});

test.each([
  ["a working frame", true, undefined],
  ["a hook alone", false, "started"],
] as const)("C-TURN-04 work resumed by %s is an edge only if no frame showed it", (_, isDrawn, edge) => {
  const watcher = new TurnStateWatcher();
  watcher.arm();
  watcher.adoptWorkingClearance(working, isDrawn);
  expect(watcher.observe(working)).toBe(edge);
  expect(watcher.observe(working)).toBeUndefined();
  expect(watcher.observe(idle)).toBe("ended");
});
