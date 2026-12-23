/**
 * The rollout ends a Codex turn. A screen that looks finished waits for that record, and stands
 * in for it with one warning when none comes (PRD §5.3, §7A.3, C-TURN-02).
 */
import { expect, test, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/codex/hooks/index.ts";
import { turnEndRecordLimitMs } from "../../src/codex/session/rendered-end.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { becomeReady, ptys } from "./helpers.ts";
import { idle } from "./permission-turn-harness.ts";
import { recordedSuccessor } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";
import { workingTurn } from "./shared-turn-harness.ts";

const interrupted = codexTty(capturedFrame("codex-0.174.0/composer/interrupted-70"));
const working = codexTty(capturedFrame("codex-0.174.0/composer/working-70"));
const screens = [
  ["idle", idle],
  ["interrupted", interrupted],
] as const;

async function recordedTurn(initial?: "submit_only") {
  const h = await workingTurn(initial);
  const warnings: string[] = [];
  h.session.on("warning", ({ code }) => warnings.push(code));
  const ends = () => h.session.statusDecisions().filter(({ to }) => to === "ready");
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const aborted = recordedSuccessor(h.turnId).end;
  return { ...h, warnings, lastEnd: () => ends().at(-1)?.evidence, wait, aborted };
}

test.each(
  screens,
)("C-TURN-02 an %s screen waits for the rollout's end record", async (_, screen) => {
  const h = await recordedTurn();
  await h.paint(screen);
  expect(h.events).toEqual(["running"]);
  expect(h.session.statusDecisions().at(-1)).toMatchObject({
    evidence: "rendered_turn_ended",
    to: undefined,
    reason: "ignored: waiting for Codex to record the turn's end",
  });
  h.append(h.aborted);
  await h.poll();
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.lastEnd()).toBe("rollout_turn_ended");
  await h.wait(turnEndRecordLimitMs);
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.warnings).toEqual([]);
});

test.each(
  screens,
)("C-TURN-02 an %s screen reads a record already written, at once", async (_, screen) => {
  const h = await recordedTurn();
  h.append(h.aborted);
  await h.paint(screen);
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.lastEnd()).toBe("rollout_turn_ended");
});

test("C-TURN-02 the screen ends a turn with no record at the limit, with one warning", async () => {
  const h = await recordedTurn();
  await h.paint(idle);
  await h.wait(turnEndRecordLimitMs - 1_000);
  await h.paint(interrupted); // A later finished screen does not restart the wait.
  await h.wait(999);
  expect(h.events).toEqual(["running"]);
  await h.wait(1);
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.lastEnd()).toBe("rendered_turn_ended");
  h.append(h.aborted); // A record this late changes nothing.
  await h.wait(turnEndRecordLimitMs);
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
});

test("C-TURN-02 a record found by the scan at the limit still decides", async () => {
  const h = await recordedTurn();
  await h.paint(idle);
  await h.wait(turnEndRecordLimitMs - 1);
  h.append(h.aborted);
  await h.wait(1);
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.lastEnd()).toBe("rollout_turn_ended");
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 a working frame takes back a finished screen", async () => {
  const h = await recordedTurn();
  await h.paint(idle);
  await h.wait(turnEndRecordLimitMs - 1_000);
  await h.paint(working);
  await h.wait(turnEndRecordLimitMs);
  expect(h.events).toEqual(["running"]);
  await h.paint(idle);
  await h.wait(turnEndRecordLimitMs - 1);
  expect(h.events).toEqual(["running"]);
  await h.wait(1);
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
});

test.each([
  "rollout start",
  "submit hook",
])("C-TURN-02 a wait cannot end the turn a later %s began", async (evidence) => {
  const h = await recordedTurn();
  await h.paint(idle);
  await h.session.sendKeys("next\r");
  const next = recordedSuccessor("next-root");
  if (evidence === "rollout start") h.append(h.aborted, next.start);
  else
    await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: "codex-1",
      turn_id: "next-root",
      prompt: "next",
      cwd: h.cwd,
    } satisfies CodexHookEventFor<"UserPromptSubmit">);
  await h.wait(turnEndRecordLimitMs * 2);
  expect(h.events).toEqual(["running"]);
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 an accepted Stop ends the turn during the wait", async () => {
  const h = await recordedTurn();
  await h.paint(idle);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.lastEnd()).toBe("hook_turn_ended");
  await h.wait(turnEndRecordLimitMs);
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 a first turn, known only from its submit hook, waits for its record", async () => {
  const h = await recordedTurn("submit_only");
  await h.paint(working);
  await h.paint(interrupted);
  expect(h.events).toEqual(["running"]);
  h.append(h.aborted);
  await h.poll();
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.lastEnd()).toBe("rollout_turn_ended");
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 with no rollout attached the screen ends a turn at once", async () => {
  const { session, cwd, paint } = await launch();
  const warnings: string[] = [];
  session.on("warning", ({ code }) => warnings.push(code));
  await becomeReady(session.elwoodSessionId, cwd);
  await paint(idle);
  const sent = session.sendPrompt("first", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(300);
  await sent;
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    turn_id: "first-root",
    prompt: "first",
    cwd,
  } satisfies CodexHookEventFor<"UserPromptSubmit">);
  await paint(working);
  expect(session.status).toBe("running");
  await paint(interrupted);
  expect(session.status).toBe("ready");
  expect(warnings).toEqual([]);
});

test("C-TURN-02 closing the session drops the wait", async () => {
  const h = await recordedTurn();
  await h.paint(idle);
  const killed = h.session.kill();
  await h.wait(turnEndRecordLimitMs * 2);
  await killed;
  expect(h.events).not.toContain("ready");
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 a throwing status listener cannot undo the fallback", async () => {
  const h = await recordedTurn();
  h.session.on("status", ({ status }) => {
    if (status === "ready") throw new Error("listener");
  });
  await h.paint(idle);
  await h.wait(turnEndRecordLimitMs);
  expect(h.session.status).toBe("ready");
});
