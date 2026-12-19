/** A matching rollout end separates a hook-only root from its successor (PRD §7A.3). */
import { expect, test } from "vitest";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { recordedSuccessor } from "./rollout-successor-fixture.ts";
import { workingTurn } from "./shared-turn-harness.ts";

test("C-API-33 C-CODEX-31 a successor supersedes a submitted turn’s end", async () => {
  const h = await workingTurn("submit_only");
  const next = recordedSuccessor();
  expect(h.receipts).toMatchObject([{ sendId: "start", outcome: "delivered", turnId: h.turnId }]);
  const before = h.session.statusDecisions().length;
  h.append(h.root.end, next.start);
  await h.poll();
  expect(h.events).toEqual(["running"]);
  expect(h.session.statusDecisions().slice(before)).toStrictEqual([
    {
      evidence: "rollout_turn_ended",
      from: "running",
      to: undefined,
      reason: "ignored: a successor started in the same rollout",
    },
    expect.objectContaining({ evidence: "rollout_turn_started" }),
  ]);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running"]);
  h.append(next.end);
  await h.poll();
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_ended", to: "ready" }),
  );
});

test("C-API-33 C-CODEX-31 a delayed start after an unrelated end cannot replace a submit", async () => {
  const h = await workingTurn("submit_only");
  const delayed = recordedSuccessor("delayed");
  h.append(recordedSuccessor("unrelated").end, delayed.start);
  await h.poll();
  expect(h.session.statusDecisions()).not.toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_ended" }),
  );
  await h.stopHook(delayed.start.payload.turn_id);
  expect(h.events).toEqual(["running"]);
  h.append(h.root.end);
  await h.poll();
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-API-33 a successor does not report an already held completion twice", async () => {
  const h = await workingTurn();
  await h.paint(codexCommandApprovalRender);
  h.append(h.root.end);
  await h.poll();
  const ends = () => h.session.statusDecisions().filter((d) => d.evidence === "rollout_turn_ended");
  expect(ends()).toMatchObject([{ to: undefined, reason: "ignored: input is still blocked" }]);
  h.append(recordedSuccessor().start);
  await h.poll();
  expect(h.session.statusDecisions().at(-1)?.evidence).toBe("rollout_turn_started");
  expect(ends()).toHaveLength(1);
});
