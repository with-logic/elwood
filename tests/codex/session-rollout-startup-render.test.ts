/** A lazy SessionStart can arrive while a terminal-submitted turn is active (C-CODEX-30). */
import { writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import type { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { ptys, rolloutHeader } from "./helpers.ts";
import { recordedSuccessor } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";
import {
  first,
  idle,
  queueAfterRawEnter,
  released,
  submitted,
  working,
} from "./startup-rollout-replay.ts";

test("C-CODEX-30 a Stop for the first root cannot settle a later raw Enter", async () => {
  const h = await queueAfterRawEnter();
  const next = recordedSuccessor();
  h.append(first.start);
  await h.paint(working);
  await h.attach();
  await h.session.sendKeys("raw successor\r");
  await h.stopHook(first.start.payload.turn_id);
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual([...submitted, "raw successor\r"]);

  h.append(next.start, next.end);
  await h.paint(idle);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual([...submitted, "raw successor\r", ...released.slice(2)]);
  await h.delivery;
});

test("C-CODEX-30 an unrelated scan before first readiness cannot establish startup", async () => {
  const { session } = await launch();
  const verifyEof = vi.fn(() => true);
  (session as CodexSessionImpl).settleVerifiedRollout(verifyEof);
  expect(verifyEof).not.toHaveBeenCalled();
  expect(session.status).toBe("running");
});

test.each([
  "incomplete prefix",
  "verified root",
] as const)("C-CODEX-30 fresh working and idle can settle startup with a %s", async (prefix) => {
  const h = await queueAfterRawEnter();
  if (prefix === "incomplete prefix") writeFileSync(h.path, rolloutHeader().trimEnd().slice(0, -4));
  else h.append(first.start);
  await h.paint(idle);
  await h.attach();
  await h.paint(working);
  expect(ptys[0]!.writes).toEqual(submitted);
  await h.paint(idle);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes, JSON.stringify(h.session.statusDecisions())).toEqual(released);
  await h.delivery;
});

test("C-CODEX-30 a startup render checks for a committed successor before releasing input", async () => {
  const h = await queueAfterRawEnter();
  const next = recordedSuccessor();
  h.append(first.start);
  await h.paint(idle);
  await h.attach();
  await h.paint(working);
  const session = h.session as CodexSessionImpl;
  const nested = vi.fn(() => session.submitEvidence("rendered_turn_ended"));
  const off = session.on("codex:transcript", nested);
  h.append(first.end, next.start);
  await h.paint(idle);
  off();
  expect(nested).toHaveBeenCalled();
  expect(nested.mock.results.every(({ value }) => value?.to === undefined)).toBe(true);
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(submitted);

  h.append(next.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes, JSON.stringify(h.session.statusDecisions())).toEqual(released);
  await h.delivery;
});
