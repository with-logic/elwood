/** Status follows correlated Claude question and turn events (C-QUESTION-03). */
import { afterEach, expect, test } from "vitest";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import type { ClaudeHookHandlers } from "../../src/index.ts";
import { compactFrame, compactQuestions } from "../unit/questions/compact-fixture.ts";
import { frame } from "../unit/questions/helpers.ts";
import { composer } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);

const prompt_id = "turn-1";
const tool_use_id = "question-1";

async function setup(hooks?: ClaudeHookHandlers) {
  const h = await questionSession({ questions: compactQuestions }, hooks);
  await h.hook("UserPromptSubmit", { prompt_id, prompt: "Ask a question" });
  return h;
}

async function showQuestion(h: Awaited<ReturnType<typeof setup>>, id = tool_use_id) {
  await h.hook("PermissionRequest", { prompt_id, tool_use_id: id });
  await h.show(compactFrame);
}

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
  "Stop",
  "StopFailure",
] as const)("C-QUESTION-03 only the owning %s clears compact question status", async (ending) => {
  const h = await setup();
  await showQuestion(h);
  const fields = { stop_hook_active: false, error: "turn failed" };
  await h.hook(ending, { ...fields, prompt_id: "other" });
  expect(h.session.status).toBe("blocked");
  await h.hook(ending, { ...fields, prompt_id });
  expect(h.session.status).toBe("ready");
});

test("C-QUESTION-03 dismissal stays blocked until the successor hook is accepted", async () => {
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
  await h.show(composer());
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
  await h.hook("PostToolUseFailure", {
    prompt_id,
    tool_use_id,
    error: "interrupted",
    is_interrupt: true,
  });
  await showQuestion(h, "replacement");
  const [question] = await h.session.listQuestions();
  expect(question).toBeDefined();
  expect(h.session.status).toBe("blocked");
  await h.hook("PostToolUse", { prompt_id, tool_use_id: "replacement", tool_response: {} });
  expect(h.session.status).toBe("running");
});

test("C-QUESTION-03 a question answer preserves an independent permission block", async () => {
  const h = await setup();
  await showQuestion(h);
  await h.show(frame("Do you want to run this?\n❯ 1. Yes\n  2. No\nEsc to cancel"));
  await h.hook("PostToolUse", { prompt_id, tool_use_id, tool_response: {} });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("blocked");
  await h.show(composer());
  expect(h.session.status).toBe("running");
});

test("C-QUESTION-03 frame and answer status listener failures stay in their own diagnostics", async () => {
  const h = await setup();
  const warnings: string[] = [];
  h.session.on("warning", ({ code }) => warnings.push(code));
  h.session.on("status", ({ status }) =>
    status === "blocked" || status === "running"
      ? Promise.reject(new Error("test observer"))
      : undefined,
  );
  await showQuestion(h);
  await h.hook("PostToolUse", { prompt_id, tool_use_id, tool_response: {} });
  expect(h.session.status).toBe("running");
  expect(warnings).toEqual(["frame_observer_failed", "question_observer_failed"]);
});

test("C-QUESTION-03 closing a session suppresses a late answer status listener rejection", async () => {
  const h = await setup();
  const warnings: string[] = [];
  const listener = Promise.withResolvers<void>();
  h.session.on("warning", ({ code }) => warnings.push(code));
  await showQuestion(h);
  h.session.on("status", ({ status }) => (status === "running" ? listener.promise : undefined));
  await h.hook("PostToolUse", { prompt_id, tool_use_id, tool_response: {} });
  await h.session.kill();
  listener.reject(new Error("late test observer"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(warnings).toEqual([]);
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
