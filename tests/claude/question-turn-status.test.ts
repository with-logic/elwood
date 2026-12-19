/** Status follows correlated Claude question and turn events (C-QUESTION-03). */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import { frame } from "../unit/questions/helpers.ts";
import { composer } from "../unit/questions/lifecycle-helpers.ts";
import { failWithUnreadableMessage } from "./guidance-session-helpers.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { prompt_id, setup, showQuestion, tool_use_id } from "./question-turn-status-helpers.ts";

afterEach(disposeQuestionSessions);

test("C-QUESTION-03 a compact question blocks and its correlated answer resumes running", async () => {
  const h = await setup();
  const transitions: string[] = [];
  h.session.on("status", ({ status }) => transitions.push(status));
  await showQuestion(h);
  expect(h.session.status).toBe("blocked");
  await h.hook("PostToolUse", { prompt_id, tool_use_id, tool_response: {} });
  expect(h.session.status).toBe("running");
  expect(transitions).toEqual(["blocked", "running"]);
  await showQuestion(h, "question-2");
  expect(h.session.status).toBe("blocked");
});

test.each([
  { ending: "Stop", expected: ["ready"] },
  { ending: "StopFailure", expected: ["turn_failure", "ready"] },
] as const)("C-QUESTION-03 only the owning $ending clears compact question status", async ({
  ending,
  expected,
}) => {
  const h = await setup();
  await showQuestion(h);
  const fields = { stop_hook_active: false, error: "turn failed" };
  await h.hook(ending, { ...fields, prompt_id: "other" });
  expect(h.session.status).toBe("blocked");
  const order: string[] = [];
  h.session.on("activity", ({ kind }) => {
    if (kind === "turn_failure") order.push(kind);
  });
  h.session.on("status", ({ status }) => order.push(status));
  await h.hook(ending, { ...fields, prompt_id });
  expect(h.session.status).toBe("ready");
  expect(order).toEqual(expected);
});

test.each([
  "allowed",
  "failed open",
])("C-HOOK-11 an earlier Stop closes only its own question (%s successor)", async (outcome) => {
  const h = await setup();
  await showQuestion(h);
  if (outcome === "failed open") h.session.on("hook:UserPromptSubmit", failWithUnreadableMessage);
  const result = await h.hook("UserPromptSubmit", { prompt_id: "next", prompt: "continue" });
  expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect.soft(h.session.status).toBe("running");
  expect(await h.session.listQuestions()).toHaveLength(1);
  await h.hook("Stop", { prompt_id, stop_hook_active: false });
  expect(await h.session.listQuestions()).toEqual([]);
  expect.soft(h.session.status).toBe("running");
  await h.hook("Stop", { prompt_id: "next", stop_hook_active: false });
  expect(h.session.status).toBe("ready");
});

test("C-HOOK-24 a child submit sharing the parent's ID cannot hold its Stop", async () => {
  const h = await setup();
  await showQuestion(h);
  await h.hook("UserPromptSubmit", { agent_id: "child", prompt_id, prompt: "Child" });
  await h.hook("Stop", { prompt_id, stop_hook_active: false });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("ready");
});

test("C-QUESTION-03 the former picker keeps status blocked until the successor is accepted", async () => {
  const h = await setup({
    UserPromptSubmit: ({ prompt }) =>
      prompt === "denied" ? { decision: "block", reason: "Denied" } : undefined,
  });
  await showQuestion(h);
  await h.hook("PostToolUseFailure", {
    prompt_id,
    tool_use_id,
    error: "interrupted",
    is_interrupt: true,
  });
  expect(await h.session.listQuestions()).toEqual([]);
  if (!(h.session instanceof ClaudeSessionImpl)) throw new Error("Missing live Claude session");
  h.session.submitEvidence("hook_turn_ended");
  h.session.submitEvidence("blocking_prompt_cleared");
  expect(h.session.status).toBe("blocked");
  await h.hook("UserPromptSubmit", { prompt_id: "denied", prompt: "denied" });
  expect(h.session.status).toBe("blocked");
  await h.hook("UserPromptSubmit", { prompt_id: "accepted", prompt: "successor" });
  expect(h.session.status).toBe("running");
});

test("C-QUESTION-03 a replacement compact question keeps the previous block until it is answered", async () => {
  const h = await setup();
  await showQuestion(h);
  const [original] = await h.session.listQuestions();
  await h.hook("PostToolUseFailure", {
    prompt_id,
    tool_use_id,
    error: "interrupted",
    is_interrupt: true,
  });
  await showQuestion(h, "replacement");
  const questions = await h.session.listQuestions();
  expect(questions).toHaveLength(1);
  expect(questions[0]?.id).not.toBe(original?.id);
  expect(h.session.status).toBe("blocked");
  await h.hook("PostToolUse", { prompt_id, tool_use_id: "replacement", tool_response: {} });
  expect(h.session.status).toBe("running");
});

test("C-QUESTION-03 a question answer preserves an independent block until the prompt clears", async () => {
  const h = await setup();
  await showQuestion(h);
  await h.show(frame("Do you want to run this?\n❯ 1. Yes\n  2. No\nEsc to cancel"));
  await h.hook("PostToolUse", { prompt_id, tool_use_id, tool_response: {} });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("blocked");
  await h.show(composer());
  expect(h.session.status).toBe("running");
});

test("C-QUESTION-03 an owning Stop restores ready after an independent prompt clears", async () => {
  const h = await setup();
  await showQuestion(h);
  await h.show(frame("Do you want to run this?\n❯ 1. Yes\n  2. No\nEsc to cancel"));
  await h.hook("PostToolUse", { prompt_id, tool_use_id, tool_response: {} });
  await h.hook("Stop", { prompt_id, stop_hook_active: false });
  expect(h.session.status).toBe("blocked");
  await h.show(composer());
  expect(h.session.status).toBe("ready");
});

test("C-QUESTION-03 resume-ID persistence failure cannot suppress accepted successor status", async () => {
  const h = await setup();
  await showQuestion(h);
  if (!(h.session instanceof ClaudeSessionImpl)) throw new Error("Missing live Claude session");
  const persist = vi.spyOn(h.session, "rememberClaudeSessionId").mockImplementationOnce(() => {
    throw new Error("cannot persist the resume ID");
  });
  await h.hook("UserPromptSubmit", { prompt_id: "successor", prompt: "continue" });
  expect(persist).toHaveBeenCalledOnce();
  expect(h.session.status).toBe("running");
});

test("C-QUESTION-03 a late acceptance cannot clear the question block for a newer pending submit", async () => {
  const first = Promise.withResolvers<undefined>();
  const second = Promise.withResolvers<undefined>();
  const enteredFirst = Promise.withResolvers<void>();
  const enteredSecond = Promise.withResolvers<void>();
  const h = await setup({
    UserPromptSubmit: ({ prompt }) => {
      if (prompt === "first") {
        enteredFirst.resolve();
        return first.promise;
      }
      if (prompt === "second") {
        enteredSecond.resolve();
        return second.promise;
      }
      return undefined;
    },
  });
  await showQuestion(h);
  const earlier = h.hook("UserPromptSubmit", { prompt_id: "first", prompt: "first" });
  await enteredFirst.promise;
  const later = h.hook("UserPromptSubmit", { prompt_id: "second", prompt: "second" });
  await enteredSecond.promise;
  first.resolve(undefined);
  await earlier;
  expect(h.session.status).toBe("blocked");
  second.resolve(undefined);
  await later;
  expect(h.session.status).toBe("running");
});
