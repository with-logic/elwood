/** A matching rollout end separates a hook-only root from its successor (PRD §7A.3). */
import { expect, test } from "vitest";
import { recordedSuccessor } from "./rollout-successor-fixture.ts";
import { workingTurn } from "./shared-turn-harness.ts";

test("C-CODEX-31 a successor after a submitted root's end keeps the session running", async () => {
  const h = await workingTurn("submit_only");
  const next = recordedSuccessor();
  expect(h.receipts).toMatchObject([{ sendId: "start", outcome: "delivered", turnId: h.turnId }]);
  h.append(h.root.end, next.start);
  await h.poll();
  expect(h.events).toEqual(["running"]);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running"]);
  h.append(next.end);
  await h.poll();
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_ended", to: "ready" }),
  );
});

test("C-CODEX-31 an unrelated end cannot let a delayed start replace a submit", async () => {
  const h = await workingTurn("submit_only");
  const delayed = recordedSuccessor("delayed");
  h.append(recordedSuccessor("unrelated").end, delayed.start);
  await h.poll();
  await h.stopHook(delayed.start.payload.turn_id);
  expect(h.events).toEqual(["running"]);
  h.append(h.root.end);
  await h.poll();
  expect(h.events).toEqual(["running", "ready"]);
});
