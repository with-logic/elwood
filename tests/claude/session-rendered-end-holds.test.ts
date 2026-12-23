/**
 * A finished Claude screen beside the session's other reasons to stay running: guidance queued at
 * a `Stop`, and a question that expired (PRD §5.3, §6.5, C-TURN-02, C-HOOK-24, C-QUESTION-03).
 */
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import type { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import type { ClaudeHookHandlers } from "../../src/index.ts";
import { limitMs } from "../helpers/watch-ends.ts";
import { resetFakes } from "./helpers.ts";
import { recordedTurn, rows } from "./recorded-turn-harness.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

async function turn(hooks?: ClaudeHookHandlers) {
  const h = await recordedTurn(hooks);
  onTestFinished(h.close);
  return h;
}

test("C-TURN-02 C-HOOK-24 guidance that still holds the turn spends the finished screen", async () => {
  const answer = Promise.withResolvers<{ decision: "block"; reason: string }>();
  const h = await turn({
    UserPromptSubmit: ({ prompt }) => (prompt === "note" ? answer.promise : undefined),
  });
  h.append(rows.prompt, rows.text);
  await h.finish();
  const screened = h.hook("UserPromptSubmit", { prompt: "note", prompt_id: "p1" });
  await h.wait(1);
  await h.stop(); // Held: a handler is still screening the guidance.
  await h.wait(100);
  expect(h.lastReason()).toContain("is still screening guidance");
  const decided = h.session.statusDecisions().length;
  await h.wait(limitMs * 2);
  expect(h.session.statusDecisions()).toHaveLength(decided); // No repeated tries.
  expect(h.session.status).toBe("running");
  answer.resolve({ decision: "block", reason: "no" });
  await screened;
  expect(h.session.status).toBe("ready");
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 C-HOOK-24 a finished screen that only waits does not release a held Stop", async () => {
  const h = await turn();
  await h.hook("UserPromptSubmit", { prompt: "note", prompt_id: "p1" });
  h.append(rows.prompt, rows.text);
  await h.stop(); // Held: Claude runs the allowed guidance as a new turn.
  h.append(rows.toolCall);
  await h.finish();
  expect(h.lastReason()).toBe("ignored: waiting for Claude to record the turn's end");
  await h.hook("Stop", { prompt_id: "q1", stop_hook_active: false });
  expect(h.session.status).toBe("ready");
  expect(h.lastEnd()).toBe("hook_turn_ended");
});

test("C-TURN-02 C-QUESTION-03 an end that already waited for something else does not wait again", async () => {
  const h = await turn();
  h.append(rows.prompt, rows.text);
  await h.finish();
  const internal = h.session as unknown as ClaudeSessionImpl;
  internal.submitEvidence("rendered_turn_ended", false, "Idle composer after question expiry");
  expect(h.session.status).toBe("ready");
  await h.wait(limitMs * 2);
  expect(h.warnings).toEqual([]);
});
