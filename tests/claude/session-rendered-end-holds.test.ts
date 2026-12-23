/**
 * A finished Claude screen beside the session's other reasons to stay running: guidance queued at
 * a `Stop`, and a question that expired (PRD §5.3, §6.5, C-TURN-02, C-HOOK-24, C-QUESTION-03).
 */
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { queuedTurnHangLimitMs } from "../../src/claude/session/guidance/ledger.ts";
import type { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import type { ClaudeHookHandlers } from "../../src/index.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { limitMs } from "../helpers/watch-ends.ts";
import { compactFrame, compactQuestions } from "../unit/questions/compact-fixture.ts";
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

const guidance = { prompt: "note", prompt_id: "p1" };

test.each([
  ["the held Stop", 100],
  ["the limit", limitMs],
])("C-TURN-02 C-HOOK-24 guidance that still holds the turn at %s spends the screen", async (at, ms) => {
  const answer = Promise.withResolvers<{ decision: "block"; reason: string }>();
  const h = await turn({
    UserPromptSubmit: ({ prompt }) => (prompt === "note" ? answer.promise : undefined),
  });
  h.append(rows.prompt, rows.text);
  if (at === "the held Stop") await h.finish();
  const screened = h.hook("UserPromptSubmit", guidance);
  await h.wait(1);
  await h.stop(); // Held: a handler is still screening the guidance.
  if (at === "the limit") {
    h.append(rows.toolCall);
    await h.finish();
  }
  await h.wait(ms);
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
  await h.hook("UserPromptSubmit", guidance);
  h.append(rows.prompt, rows.text);
  await h.stop(); // Held: Claude runs the allowed guidance as a new turn.
  h.append(rows.toolCall);
  await h.finish();
  expect(h.lastReason()).toBe("ignored: waiting for Claude to record the turn's end");
  await h.work();
  await h.wait(queuedTurnHangLimitMs);
  expect(h.session.status).toBe("ready");
  expect(h.warnings).toEqual(["queued_turn_unconfirmed"]);
});

test("C-TURN-02 C-QUESTION-03 a question over a finished screen ends that screen's say", async () => {
  const h = await turn();
  h.append(rows.prompt, rows.toolCall);
  await h.finish();
  const question = {
    prompt_id: "p1",
    tool_use_id: "question-1",
    tool_name: "AskUserQuestion",
    tool_input: { questions: compactQuestions },
  };
  await h.hook("PermissionRequest", question);
  const { lines, cursorRow, cursorX } = compactFrame;
  await h.paint(`\u001b[2J\u001b[H${lines.join("\r\n")}\u001b[${cursorRow + 1};${cursorX + 1}H`);
  expect(h.statuses).toEqual(["blocked"]);
  await h.wait(limitMs * 2);
  await h.hook("PostToolUse", { ...question, tool_response: {} }); // Answered, with no new frame.
  expect(h.statuses).toEqual(["blocked", "running"]);
  await h.wait(limitMs * 2);
  expect(h.statuses).toEqual(["blocked", "running"]);
  await h.finishWithBanner(); // A new finished screen gets its own wait.
  await h.wait(limitMs - 200);
  expect(h.statuses).toEqual(["blocked", "running"]);
  h.append(rows.interrupt);
  await h.wait(100);
  expect(h.statuses).toEqual(["blocked", "running", "ready"]);
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 a finished screen seen while blocked starts no wait", async () => {
  const h = await turn();
  h.append(rows.prompt, rows.toolCall);
  await h.paint(permissionScreen);
  expect(h.session.status).toBe("blocked");
  (h.session as unknown as ClaudeSessionImpl).submitEvidence("rendered_turn_ended");
  expect(h.lastReason()).toBe("ignored: rendered_turn_ended must not reopen a blocked session");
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
