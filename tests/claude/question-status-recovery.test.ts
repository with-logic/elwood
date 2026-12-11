/** Public status after a compact Claude question leaves the native screen (C-QUESTION-03). */
import { afterEach, expect, test } from "vitest";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import { text as compactQuestion } from "../unit/questions/compact-fixture.ts";
import { frame } from "../unit/questions/helpers.ts";
import { composer, nativeQuestions } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

const compactQuestions = nativeQuestions.slice(0, 1);
const compactFrame = { ...frame(compactQuestion), cursorRow: 4, cursorX: 2 };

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
  expect(h.session.status).toBe("blocked");
  await h.hook("PostToolUseFailure", { ...owner, error: "failed" });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("blocked");
  await h.show({ ...frame(""), cursorRow: 0 });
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
  h.session.on("warning", ({ code }) => warnings.push(code));
  h.session.on("status", ({ status }) => {
    if (status === "blocked") throw new Error("status listener");
  });
  await h.hook("PermissionRequest", owner);
  await h.show(compactFrame);
  expect(await h.session.listQuestions()).toHaveLength(1);
  expect(warnings).toEqual(["frame_observer_failed"]);
});

test("C-QUESTION-03 a status listener failure after a closing hook stays in the question diagnostic", async () => {
  const h = await openCompactQuestion();
  const warnings: string[] = [];
  h.session.on("warning", ({ code }) => warnings.push(code));
  h.session.on("status", ({ status }) => {
    if (status === "running") throw new Error("status listener");
  });
  await h.hook("PostToolUse", { ...owner, tool_response: {} });
  expect(h.session.status).toBe("running");
  expect(warnings).toEqual(["question_observer_failed"]);
});
