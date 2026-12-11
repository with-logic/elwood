/** Public status after a compact Claude question leaves the native screen (C-QUESTION-03). */
import { afterEach, expect, test } from "vitest";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import type { ElwoodQuestionRequest } from "../../src/index.ts";
import { compactFrame, compactQuestions } from "../unit/questions/compact-fixture.ts";
import { frame } from "../unit/questions/helpers.ts";
import { composer } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);

const owner = { prompt_id: "prompt-1" };
async function openCompactQuestion() {
  const h = await questionSession({ questions: compactQuestions }, undefined, "question");
  await h.hook("PermissionRequest", owner);
  await h.show(compactFrame);
  return h;
}

test("C-QUESTION-03 an owning Stop clears compact question status", async () => {
  const h = await openCompactQuestion();
  expect(h.session.status).toBe("blocked");
  await h.hook("Stop", { ...owner, stop_hook_active: false });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("ready");
});

test("C-QUESTION-03 a rendered interrupt clears compact question status", async () => {
  const h = await openCompactQuestion();
  expect(h.session.status).toBe("blocked");
  await h.show({ ...frame("⎿ Interrupted"), cursorRow: 0 });
  expect(h.session.status).toBe("ready");
});

test("C-QUESTION-03 closing a compact question preserves an independent permission block", async () => {
  const h = await openCompactQuestion();
  await h.show(frame("Do you want to run this?\n❯ 1. Yes\n  2. No\nEsc to cancel"));
  await h.hook("Stop", { ...owner, stop_hook_active: false });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("blocked");
  await h.show(composer());
  expect(h.session.status).toBe("ready");
});

test("C-QUESTION-03 an unavailable compact question still blocks until the panel leaves", async () => {
  const h = await openCompactQuestion();
  if (!(h.session instanceof ClaudeSessionImpl)) throw new Error("Missing live Claude session");
  h.session.submitEvidence("initial_ready");
  h.session.submitEvidence("blocking_prompt_cleared", true);
  h.session.submitEvidence("hook_turn_ended");
  expect(h.session.status).toBe("blocked");
  await h.hook("PostToolUseFailure", { ...owner, error: "failed" });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("blocked");
  await h.show(frame("❯ a prompt echoed in the transcript"));
  expect(h.session.status).toBe("blocked");
  await h.show(composer());
  expect(h.session.status).toBe("ready");
});

test("C-QUESTION-03 an unavailable question followed by a working paint keeps queued input held", async () => {
  const h = await openCompactQuestion();
  const statuses: string[] = [];
  h.session.on("status", ({ status }) => statuses.push(status));
  const sent = h.session.sendMessage("send after Claude finishes");
  void sent.catch(() => undefined);
  await h.hook("PostToolUseFailure", { ...owner, error: "failed" });
  expect(h.session.status).toBe("blocked");
  await h.show(frame("❯ \n  ⏵⏵ bypass permissions · esc to interrupt · ← for agents"));
  expect(h.session.status).toBe("running");
  expect(statuses).toEqual(["running"]);
  expect(h.pty.writes).toEqual([]);
  await h.hook("Stop", { ...owner, stop_hook_active: false });
  await h.show(composer());
  await sent;
});

test("C-QUESTION-03 a question status listener failure is reported as a frame failure", async () => {
  const h = await questionSession({ questions: compactQuestions }, undefined, "question");
  const warnings: string[] = [];
  const raised: ElwoodQuestionRequest[] = [];
  h.session.on("warning", ({ code }) => warnings.push(code));
  h.session.on("question", (event) => {
    if (event.phase === "raised") raised.push(event.request);
  });
  h.session.on("status", ({ status }) => {
    if (status === "blocked") throw new Error("status listener");
  });
  await h.hook("PermissionRequest", owner);
  await h.show(compactFrame);
  expect(raised).toHaveLength(1);
  expect(await h.session.listQuestions()).toEqual(raised);
  expect(warnings).toEqual(["frame_observer_failed"]);
});

test("C-QUESTION-03 a rejecting status listener after a closing hook uses the question diagnostic", async () => {
  const h = await openCompactQuestion();
  const warnings: string[] = [];
  h.session.on("warning", ({ code }) => warnings.push(code));
  h.session.on("status", ({ status }) => {
    if (status === "running") return Promise.reject(new Error("status listener"));
    return undefined;
  });
  await h.hook("PostToolUse", { ...owner, tool_response: {} });
  expect(h.session.status).toBe("running");
  expect(warnings).toEqual(["question_observer_failed"]);
});

test("C-QUESTION-03 a late status rejection after question closure stays quiet after shutdown", async () => {
  const h = await openCompactQuestion();
  const warnings: string[] = [];
  const listener = Promise.withResolvers<void>();
  h.session.on("warning", ({ code }) => warnings.push(code));
  h.session.on("status", ({ status }) => {
    if (status === "running") return listener.promise;
    return undefined;
  });
  await h.hook("PostToolUse", { ...owner, tool_response: {} });
  expect(h.session.status).toBe("running");
  await h.session.kill();
  listener.reject(new Error("late status listener"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(warnings).toEqual([]);
});
