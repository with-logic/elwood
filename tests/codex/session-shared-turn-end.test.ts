/** A verified Codex completion can own the latest shared Enter (PRD §7A.3, C-CODEX-31). */
import { appendFileSync } from "node:fs";
import { expect, test } from "vitest";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { recordedSuccessor } from "./rollout-successor-fixture.ts";
import { workingTurn } from "./shared-turn-harness.ts";

test.each([
  "completion",
  "interruption",
])("C-API-33 C-CODEX-31 shared %s without Stop or repaint", async (kind) => {
  const h = await workingTurn();
  await h.sendAndEcho("follow-up");
  expect(h.receipts.at(-1)).toMatchObject({
    sendId: "follow-up",
    outcome: "delivered",
    turnId: h.turnId,
  });
  const end = kind === "completion" ? h.root.end : recordedSuccessor(h.turnId).end;
  h.append(end);
  await h.poll();
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.session.statusDecisions().at(-1)).toMatchObject({
    evidence: "rollout_turn_ended",
    from: "running",
    to: "ready",
  });
});

test("C-CODEX-31 an incomplete scan keeps a shared end pending through Stop", async () => {
  const h = await workingTurn();
  await h.sendAndEcho("follow-up");
  const next = recordedSuccessor();
  h.append(h.root.end);
  appendFileSync(h.path, JSON.stringify(next.start));
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running"]);
  appendFileSync(h.path, "\n");
  await h.poll();
  expect(h.events).toEqual(["running"]);
  h.append(next.end);
  await h.poll();
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 a rendered end scans for a successor after a shared Enter", async () => {
  const h = await workingTurn();
  await h.sendAndEcho("follow-up");
  const next = recordedSuccessor();
  h.append(h.root.end, next.start);
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "rendered_turn_ended",
      reason: "ignored: a newer Codex submission owns the turn",
    }),
  );
  expect(h.events).toEqual(["running"]);
  h.append(next.end);
  await h.poll();
  expect(h.events).toEqual(["running", "ready"]);
});
