/** Physical Codex submissions own queue release in Enter order (PRD §7A.3, C-HOOK-15). */
import { expect, test, vi } from "vitest";
import { CodexSubmissionOrder } from "../../src/codex/session/submission-order.ts";
import type { PreparedPaste } from "../../src/core/input/paste-guard.ts";
import { digestPrompt } from "../../src/core/input/prompt-digest.ts";

function setup() {
  const prepared: PreparedPaste = {};
  const order = new CodexSubmissionOrder();
  const enter = (text: string, guidance = false) =>
    order.enter(digestPrompt(text), guidance, () => {}, prepared);
  const submit = (turnId: string, text: string) =>
    order.observeSubmit(turnId, () => digestPrompt(text));
  return { order, enter, submit, prepared };
}
const predecessor = { id: "A", prompt: "first", accepted: false };
const successor = { id: "B", prompt: "second", accepted: true };

test.each([
  { name: "before the successor's echo", echoes: [predecessor, successor] },
  { name: "after the successor's echo", echoes: [successor, predecessor] },
])("C-HOOK-15 a predecessor echo $name cannot select the Stop owner", async ({ echoes }) => {
  const { order, enter, submit } = setup();
  await enter("first");
  order.observeWorking();
  await enter("second");
  expect(order.awaitsSuccessor).toBe(true);
  for (const { id, prompt, accepted } of echoes) expect(submit(id, prompt)).toBe(accepted);
  expect(order.awaitsSuccessor).toBe(false);
});

test("C-HOOK-15 a screen-only predecessor's first native ID and its echo still need a distinct start", async () => {
  const { order, enter, submit } = setup();
  order.observeWorking();
  await enter("second");
  order.observeVerifiedStart("A");
  order.observeVerifiedStart("A"); // The same ambiguous record cannot consume a second Enter.
  expect(order.finishTurn("rendered")).toBe(false);
  expect(submit("A", "second")).toBe(false);
  order.observeVerifiedStart("B");
  expect(order.awaitsSuccessor).toBe(false);
});

test("C-HOOK-15 a distinct verified start identifies a known turn's successor", async () => {
  const { order, enter, submit } = setup();
  submit("A", "first");
  await enter("second");
  order.observeVerifiedStart("A");
  expect(order.awaitsSuccessor).toBe(true);
  order.observeVerifiedStart("B");
  expect(order.awaitsSuccessor).toBe(false);
  expect(submit("A", "first")).toBe(false);
});

test("C-HOOK-15 same-turn guidance preserves the active owner and failed Enter restores it", async () => {
  const { order, enter, submit } = setup();
  await enter("first");
  submit("A", "first");
  await enter("guide", true);
  expect(order.acceptsStop("A")).toBe(true);
  expect(order.ownsStop("A")).toBe(true);
  expect(order.awaitsSuccessor).toBe(false);
  const dispatch = vi.fn().mockRejectedValue(new Error("write failed"));
  const sending = order.enter(digestPrompt("second"), false, dispatch);
  await expect(sending).rejects.toThrow("write failed");
  expect(order.acceptsStop("A")).toBe(true);
  expect(order.ownsStop("A")).toBe(true);
  expect(order.awaitsSuccessor).toBe(false);
});

test("C-HOOK-15 a fresh rendered end can confirm only input entered from its live Stop", async () => {
  const { order, enter, prepared } = setup();
  order.observeWorking();
  await enter("first");
  expect(order.finishTurn("rendered")).toBe(false);
  expect(order.awaitsSuccessor).toBe(true);
  prepared.enteredFromOwningStop = true;
  await enter("second");
  expect(order.finishTurn("rendered")).toBe(true);
  expect(order.awaitsSuccessor).toBe(false);
});

test("C-HOOK-15 identical outstanding Enters require a distinct native start to select the successor", async () => {
  const { order, enter, submit } = setup();
  await enter("same");
  order.observeWorking();
  await enter("same");
  expect(submit("A", "same")).toBe(false);
  order.observeVerifiedStart("A");
  expect(order.awaitsSuccessor).toBe(true);
  order.observeVerifiedStart("B");
  expect(order.awaitsSuccessor).toBe(false);
  expect(submit("A", "same")).toBe(false);
});

test("C-HOOK-15 a delayed verified predecessor cannot replace a confirmed successor or grant its Stop", async () => {
  const { order, enter, submit } = setup();
  await enter("first");
  order.observeWorking();
  await enter("second");
  submit("B", "second");
  order.observeVerifiedStart("A");
  expect(order.acceptsStop("A")).toBe(false);
  expect(order.acceptsStop("B")).toBe(true);
  const digest = vi.fn<() => string>();
  expect(order.observeSubmit("B", digest)).toBe(true);
  expect(digest).not.toHaveBeenCalled();
  expect(order.finishTurn("hook", "B")).toBe(true);
  expect(order.acceptsStop("B")).toBe(false);
  expect(submit("B", "second")).toBe(false);
  order.observeVerifiedStart("B");
  expect(order.acceptsStop("unseen")).toBe(true);
});

test("C-HOOK-15 only a fresh working edge after the predecessor's end can complete the rendered successor", async () => {
  const { order, enter } = setup();
  order.observeWorking();
  await enter("second");
  order.observeWorking();
  expect(order.finishTurn("rendered")).toBe(false);
  expect(order.awaitsSuccessor).toBe(true);
  expect(order.finishTurn("rendered")).toBe(false); // A duplicate end has no intervening work.
  expect(order.awaitsSuccessor).toBe(true);
  order.observeWorking();
  expect(order.awaitsSuccessor).toBe(true);
  expect(order.acceptsStop("other")).toBe(false);
  expect(order.finishTurn("rendered")).toBe(true);
  expect(order.awaitsSuccessor).toBe(false);
  await enter("next");
  order.observeWorking();
  await enter("another overlap");
  expect(order.finishTurn("rendered")).toBe(false);
  order.observeWorking();
  await enter("following");
  expect(order.finishTurn("rendered")).toBe(false);
  order.observeWorking();
  expect(order.finishTurn("rendered")).toBe(true);
});

test("C-HOOK-15 a render cannot identify the last of multiple overlapping immediate Enters", async () => {
  const { order, enter } = setup();
  order.observeWorking();
  await enter("second");
  await enter("third");
  expect(order.finishTurn("rendered")).toBe(false);
  order.observeWorking();
  expect(order.finishTurn("rendered")).toBe(false);
  expect(order.awaitsSuccessor).toBe(true);
});

test("C-HOOK-15 a dispatch that throws after synchronous acceptance retains the accepted owner", async () => {
  const { order, enter, submit } = setup();
  await enter("first");
  submit("A", "first");
  await expect(
    order.enter(digestPrompt("second"), false, () => {
      submit("B", "second");
      throw new Error("after delivery");
    }),
  ).rejects.toThrow("after delivery");
  expect(submit("A", "first")).toBe(false);
  expect(order.acceptsStop("B")).toBe(true);
});

test.each([
  "rendered",
  "hook",
] as const)("C-HOOK-15 B's hook preserves its %s end across A's delayed idle", async (end) => {
  const { order, enter, submit } = setup();
  submit("A", "first");
  await enter("second");
  submit("B", "second");
  expect(order.finishTurn("clearance")).toBe(false);
  expect(order.finishTurn("rendered")).toBe(false);
  expect(order.finishTurn("rendered")).toBe(false);
  expect(order.finishTurn("hook", "A")).toBe(false);
  expect(order.finishTurn("hook")).toBe(false);
  expect(order.acceptsStop("B")).toBe(true);
  order.observeWorking();
  expect(order.finishTurn(end, "B")).toBe(true);
});

test("C-HOOK-15 guidance preserves a pending owner and an unpaired compatible Stop remains usable", async () => {
  const { order, enter, submit } = setup();
  await enter("initial", true);
  await enter("guidance", true);
  expect(submit("raw", "different")).toBe(true);
  expect(order.finishTurn("hook")).toBe(true);
  expect(order.finishTurn("hook", "raw")).toBe(false);
  expect(order.finishTurn("rendered")).toBe(true);
});

test("C-HOOK-15 a matching predecessor Stop separates the following rendered owner", async () => {
  const { order, enter, submit } = setup();
  submit("A", "first");
  await enter("second");
  expect(order.finishTurn("hook", "A")).toBe(false);
  order.observeWorking();
  expect(order.finishTurn("rendered")).toBe(true);
});
