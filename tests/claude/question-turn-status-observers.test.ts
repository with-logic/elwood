/** Status observer and dispatch failures at the compact Claude question lifecycle. */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { prompt_id, setup, showQuestion, tool_use_id } from "./question-turn-status-helpers.ts";

afterEach(disposeQuestionSessions);

test("C-QUESTION-03 a status dispatch error during answer closure produces a diagnostic", async () => {
  const h = await setup();
  await showQuestion(h);
  if (!(h.session instanceof ClaudeSessionImpl)) throw new Error("Missing live Claude session");
  const original = h.session.submitEvidence.bind(h.session);
  const dispatch = vi.spyOn(h.session, "submitEvidence").mockImplementation((...args) => {
    if (args[0] === "blocking_prompt_cleared") throw new Error("test dispatch failure");
    return original(...args);
  });
  const warnings: Array<{ code: string; phase?: string }> = [];
  h.session.on("warning", (warning) => warnings.push(warning));
  await h.hook("PostToolUse", { prompt_id, tool_use_id, tool_response: {} });
  dispatch.mockRestore();
  expect(warnings).toMatchObject([{ code: "question_observer_failed", phase: "status" }]);
});

test("C-QUESTION-03 frame and answer status listener failures stay in their own diagnostics", async () => {
  const h = await setup();
  const warnings: Array<{ code: string; phase?: string }> = [];
  h.session.on("warning", (warning) => warnings.push(warning));
  h.session.on("status", ({ status }) =>
    status === "blocked" || status === "running"
      ? Promise.reject(new Error("test observer"))
      : undefined,
  );
  await showQuestion(h);
  await h.hook("PostToolUse", { prompt_id, tool_use_id, tool_response: {} });
  expect(h.session.status).toBe("running");
  expect(warnings).toMatchObject([
    { code: "frame_observer_failed" },
    { code: "question_observer_failed", phase: "status" },
  ]);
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
