/**
 * A finished Codex screen that could not end its turn at the limit tries again until it can, even
 * once Elwood has stopped reading the rollout (PRD §5.3, C-TURN-02, C-API-48).
 */
import { appendFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/index.ts";
import { firstPermissionPrompt, idle } from "./permission-turn-harness.ts";
import { interrupted, limitMs, recordedTurn, watchEnds, working } from "./recorded-turn-harness.ts";

/** Elwood stops reading a rollout whose scan throws, so nothing else can retry the wait. */
const stopPolling = () =>
  vi.spyOn(CodexTranscriptWatcher.prototype, "scan").mockImplementationOnce(() => {
    throw new Error("test poll error");
  });

test("C-TURN-02 C-API-48 a resize across the limit is reported once polling has stopped", async () => {
  const h = await recordedTurn();
  await h.paint(idle);
  stopPolling();
  await h.wait(limitMs - 100);
  await h.session.resize({ cols: 70, rows: 41 });
  await h.wait(100);
  expect(h.events).toEqual(["running", "ready"]);
  expect(h.boundaries).toEqual([]); // The resized screen is not drawn yet.
  await h.wait(1_000);
  expect(h.boundaries).toEqual(["rendered"]);
  expect(h.warnings).toEqual(["transcript_poll_stopped", "turn_end_unrecorded"]);
});

/** A turn whose end record is cut off, past the limit, behind a permission nobody has answered. */
async function heldPastLimit() {
  const h = await firstPermissionPrompt();
  const seen = watchEnds(h.session);
  const decision = Promise.withResolvers<{ behavior: "allow" }>();
  h.session.on("hook:PermissionRequest", () => decision.promise);
  const permission = h.tool("PermissionRequest", "other"); // Unknown owner: it holds this turn.
  await seen.wait(1);
  await h.submit();
  await h.start();
  await h.paint(working);
  await h.paint(idle);
  h.end();
  appendFileSync(h.path, "{");
  await seen.wait(1_000);
  const release = async () => {
    decision.resolve({ behavior: "allow" });
    await permission;
  };
  return { ...h, ...seen, release };
}

test("C-TURN-02 a permission answered after the limit ends the turn once polling has stopped", async () => {
  const h = await heldPastLimit();
  stopPolling();
  await h.wait(limitMs);
  expect(h.session.status).toBe("running");
  await h.release();
  await h.wait(500);
  expect(h.session.status).toBe("ready");
  expect(h.boundaries).toEqual(["rendered"]);
  expect(h.warnings).toContain("transcript_poll_stopped");
  expect(h.warnings.at(-1)).toBe("turn_end_unrecorded");
});

test("C-TURN-02 a frame drawn as the permission clears does not skip the warning", async () => {
  const h = await heldPastLimit();
  await h.wait(limitMs);
  await h.release();
  await h.paint(interrupted);
  await h.wait(1_000);
  expect(h.session.status).toBe("ready");
  expect(h.lastEnd()).toBe("rendered_turn_ended");
  expect(h.warnings).toEqual(["turn_end_unrecorded"]);
});
