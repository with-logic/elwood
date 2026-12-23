/**
 * Work that Codex reports while a finished screen waits for its turn's end record, often before it
 * draws a new frame: an answered permission, or the turn's own start (PRD §5.3, C-TURN-02,
 * C-ATTN-02).
 */
import { appendFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { approval } from "./approval-frame.ts";
import { firstPermissionPrompt, idle } from "./permission-turn-harness.ts";
import { interrupted, limitMs, recordedTurn, watchEnds, working } from "./recorded-turn-harness.ts";

/** A finished screen whose turn then asks for a permission, so the session is `blocked`. */
async function blockedOverFinishedScreen() {
  const h = await firstPermissionPrompt();
  await h.submit();
  await h.start();
  await h.paint(working);
  await h.paint(idle);
  const seen = watchEnds(h.session);
  await h.tool("PermissionRequest");
  const statuses: string[] = [];
  h.session.on("status", ({ status }) => statuses.push(status));
  /** Codex's record that the command ran, which also clears its permission. */
  const recordCommand = () =>
    h.append({
      type: "event_msg",
      timestamp: new Date().toISOString(),
      payload: {
        type: "item_completed",
        thread_id: "codex-1",
        turn_id: h.turn,
        item: { type: "CommandExecution", id: h.turn, status: "completed" },
      },
    });
  return { ...h, ...seen, statuses, recordCommand };
}

test.each([
  ["with an end record cut off", true],
  ["with no end record", false],
])("C-TURN-02 a permission answered after the limit, %s and no new frame, ends the turn", async (_, isCutOff) => {
  const h = await blockedOverFinishedScreen();
  if (isCutOff) {
    h.end();
    appendFileSync(h.path, "{");
  }
  await h.wait(limitMs + 1_000);
  expect(h.session.status).toBe("blocked");
  await h.tool("PostToolUse");
  await h.wait(limitMs - 1);
  expect(h.statuses).toEqual(["running"]); // The turn may still go on, so it gets a full wait.
  await h.wait(1);
  expect(h.statuses).toEqual(["running", "ready"]);
  expect(h.lastEnd()).toBe("rendered_turn_ended");
  expect(h.boundaries).toEqual(["rendered"]);
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
  const killed = h.session.kill();
  await h.wait(1_000);
  await killed;
  expect(vi.getTimerCount()).toBe(0); // The first wait's retry did not outlive it.
});

test("C-TURN-02 a permission answered during the wait starts it again", async () => {
  const h = await blockedOverFinishedScreen();
  await h.wait(limitMs - 1_000);
  await h.tool("PostToolUse");
  await h.wait(limitMs - 1);
  expect(h.statuses).toEqual(["running"]);
  await h.wait(1);
  expect(h.statuses).toEqual(["running", "ready"]);
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
});

test("C-TURN-02 a permission first cleared by the scan at the limit starts one new wait", async () => {
  const h = await blockedOverFinishedScreen();
  await h.wait(limitMs - 1);
  h.recordCommand();
  await h.wait(1);
  await h.wait(limitMs - 1);
  expect(h.statuses).toEqual(["running"]);
  await h.wait(limitMs);
  expect(h.statuses).toEqual(["running", "ready"]);
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
});

test.each([
  ["a hook, then a working frame", true],
  ["a working frame, then its hook", false],
])("C-TURN-02 work after a permission answered by %s takes back the screen", async (_, hookFirst) => {
  const h = await blockedOverFinishedScreen();
  if (!hookFirst) await h.paint(approval);
  if (hookFirst) await h.tool("PostToolUse");
  await h.paint(working);
  if (!hookFirst) await h.tool("PostToolUse");
  await h.wait(limitMs * 2);
  expect(h.statuses).toEqual(["running"]);
  await h.paint(idle);
  await h.wait(limitMs - 1);
  expect(h.statuses).toEqual(["running"]);
  await h.wait(1);
  expect(h.statuses).toEqual(["running", "ready"]);
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
});

test("C-TURN-02 a start first read during the wait gives the turn a full wait", async () => {
  const h = await recordedTurn("submit_only");
  await h.paint(working);
  await h.paint(interrupted);
  await h.wait(limitMs - 1_000);
  h.append(h.root.start);
  await h.wait(limitMs - 500);
  expect(h.events).toEqual(["running"]);
  await h.wait(1_000);
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
});
