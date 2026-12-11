/** Stop ownership and late evidence across successive Codex prompts (PRD §7A.3, C-HOOK-15). */
import { expect, test } from "vitest";
import { CodexSubmissionOrder } from "../../src/codex/session/submission-order.ts";

function setup() {
  const order = new CodexSubmissionOrder();
  const enter = (digest: string) => order.enter(digest, false, () => {});
  const submit = (id: string) => order.observeSubmit(id, () => id);
  return { order, enter, submit };
}

test("C-HOOK-15 only a known owner can lend its Stop callback's render authority", async () => {
  const { order, enter, submit } = setup();
  await enter("A");
  expect(order.acceptsStop("A")).toBe(true);
  expect(order.ownsStop("A")).toBe(false);
  submit("A");
  expect(order.ownsStop("A")).toBe(true);
  expect(order.ownsStop("foreign-turn")).toBe(false);
  order.finishTurn("rendered");
  expect(order.ownsStop("A")).toBe(false);
  await enter("B");
  submit("B");
  expect(order.finishTurn("hook", "B")).toBe(true);
  await enter("C");
  expect(order.finishTurn("hook", "A")).toBe(false);
  expect(submit("A")).toBe(false);
  expect(order.finishTurn("hook", "B")).toBe(false);
  expect(submit("C")).toBe(true);
  expect(order.finishTurn("hook", "C")).toBe(true);
});

test("C-HOOK-15 after retired IDs overflow, an unpaired stale Stop needs evidence for a new physical prompt", async () => {
  const { order, enter, submit } = setup();
  for (let i = 0; i < 65; i++) {
    const id = String(i);
    submit(id);
    order.finishTurn("hook", id);
  }
  expect(order.acceptsStop("raw")).toBe(true);
  await enter("new");
  expect(order.finishTurn("hook", "0")).toBe(false);
  order.observeVerifiedStart("0");
  expect(order.ownsStop("0")).toBe(false);
  expect(submit("0")).toBe(false);
  expect(order.finishTurn("hook", "0")).toBe(false);
  expect(submit("new")).toBe(true);
  order.observeVerifiedStart("new");
  expect(order.finishTurn("hook", "new")).toBe(true);
});

test.each([
  false,
  true,
])("C-HOOK-15 a repaint during physical forwarding retires A alone (B echoed = %s)", async (echoed) => {
  const { order, submit } = setup();
  submit("A");
  await order.enter("B", false, () => {
    expect(order.finishTurn("rendered")).toBe(false);
    if (echoed) expect(submit("B")).toBe(true);
  });
  expect(order.ownsStop("A")).toBe(false);
  expect(order.ownsStop("B")).toBe(echoed);
  expect(order.acceptsStop("A")).toBe(false);
});

test("C-HOOK-15 clearing the predecessor's dialog to idle separates its successor's working pair", async () => {
  const { order, enter, submit } = setup();
  submit("A");
  await enter("B");
  expect(order.finishTurn("clearance")).toBe(false);
  expect(order.finishTurn("clearance")).toBe(false);
  order.observeWorking();
  expect(order.finishTurn("rendered")).toBe(true);
});

test("C-HOOK-15 a B submit echo leaves A's unread native start ahead of physical C", async () => {
  const { order, enter, submit } = setup();
  await enter("A");
  order.observeWorking();
  await enter("B");
  submit("B");
  await enter("C");
  order.observeVerifiedStart("A");
  expect(order.finishTurn("hook", "A")).toBe(false);
  expect(order.awaitsSuccessor).toBe(true);
  expect(submit("C")).toBe(true);
  expect(order.finishTurn("hook", "C")).toBe(true);
});

test("C-HOOK-15 reading B's ordered start after its echo lets the next distinct start identify C", async () => {
  const { order, enter, submit } = setup();
  await enter("A");
  order.observeWorking();
  await enter("B");
  submit("B");
  await enter("C");
  order.observeVerifiedStart("B");
  expect(order.awaitsSuccessor).toBe(true);
  order.observeVerifiedStart("C");
  expect(order.ownsStop("C")).toBe(true);
});

test("C-HOOK-15 a prior A start cannot spend B's unread start after C is entered", async () => {
  const { order, enter, submit } = setup();
  submit("A");
  await enter("B");
  await enter("C");
  order.observeVerifiedStart("A");
  order.observeVerifiedStart("B");
  expect(order.awaitsSuccessor).toBe(true);
  expect(order.finishTurn("hook", "B")).toBe(false);
  order.observeVerifiedStart("C");
  expect(order.finishTurn("hook", "C")).toBe(true);
});

test("C-HOOK-15 a verified native turn without a physical Enter still owns its Stop", async () => {
  const { order, enter, submit } = setup();
  order.observeVerifiedStart("raw");
  expect(order.ownsStop("raw")).toBe(true);
  await enter("B");
  submit("B");
  order.observeVerifiedStart("B");
  order.observeVerifiedStart("foreign");
  expect(order.ownsStop("foreign")).toBe(false);
  expect(order.finishTurn("hook", "B")).toBe(true);
});

test("C-HOOK-15 a repeated Stop ID cannot replay the first prompt after two accepted submissions", async () => {
  const order = new CodexSubmissionOrder();
  await order.enter("A", false, () => {});
  order.observeSubmit("shared", () => "A");
  await order.enter("B", false, () => {}, { enteredFromOwningStop: true });
  expect(order.claimReusedTurnId("shared", () => "B")).toBe(true);
  await order.enter("A", false, () => {});
  expect(order.claimReusedTurnId("shared", () => "A")).toBe(false);
  expect(order.finishTurn("hook", "shared")).toBe(false);
});

test.each([
  { predecessors: 63, accepted: true },
  { predecessors: 64, accepted: false },
  { predecessors: 65, accepted: false },
])("C-HOOK-15 after $predecessors unconfirmed predecessors the successor's echo is accepted: $accepted", async ({
  predecessors,
  accepted,
}) => {
  const { order, enter, submit } = setup();
  for (let i = 0; i < predecessors; i++) await enter(String(i));
  await enter("successor");
  expect(submit("successor")).toBe(accepted);
  expect(order.ownsStop("successor")).toBe(accepted);
  expect(order.finishTurn("hook", "successor")).toBe(accepted);
});

test("C-HOOK-15 verified starts can name retired screen turns before identifying the successor", async () => {
  const { order, enter } = setup();
  for (let i = 0; i < 2; i++) {
    order.observeWorking();
    expect(order.finishTurn("rendered")).toBe(true);
  }
  await enter("current");
  expect(order.observeVerifiedStart("oldest")).toBe(false);
  expect(order.observeVerifiedStart("oldest")).toBe(false);
  expect(order.observeVerifiedStart("older")).toBe(false);
  expect(order.acceptsStop("oldest")).toBe(false);
  expect(order.acceptsStop("older")).toBe(false);
  expect(order.observeVerifiedStart("current")).toBe(true);
  expect(order.finishTurn("hook", "current")).toBe(true);
});

test("C-HOOK-15 an overflow of unnamed rendered turns still holds an unpaired Stop", async () => {
  const { order, enter } = setup();
  for (let i = 0; i < 65; i++) {
    order.observeWorking();
    expect(order.finishTurn("rendered")).toBe(true);
  }
  for (let i = 0; i < 64; i++) expect(order.observeVerifiedStart(`old-${i}`)).toBe(false);
  await enter("current");
  expect(order.acceptsStop("late")).toBe(false);
  order.observeWorking();
  expect(order.finishTurn("rendered")).toBe(true);
});
