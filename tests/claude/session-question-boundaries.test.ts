/** Turn endings can release only their own Claude question and message hold (PRD §5.10). */
import { afterEach, expect, test } from "vitest";
import type { ClaudeHookHandlers } from "../../src/claude/hooks/index.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { composer, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);

async function setup(hooks?: ClaudeHookHandlers) {
  const h = await questionSession(singleQuestionToolInput, hooks);
  const boundary = async (kind: "Stop" | "StopFailure" | "banner", promptId?: string) => {
    if (kind === "banner") {
      h.pty.emitData(`\x1b[2J\x1b[H${claudeTty(`  ⎿  Interrupted\n${composer().text}`)}`);
      await h.session.terminal.settled();
    } else
      await h.hook(kind, { prompt_id: promptId, error: "rate_limit", stop_hook_active: false });
  };
  return { ...h, boundary };
}

test.each([
  "Stop",
  "StopFailure",
  "banner",
] as const)("C-QUESTION-03 an unidentified %s preserves questions owned by different turns", async (ending) => {
  const h = await setup();
  await h.hook("PermissionRequest", { prompt_id: "prior", tool_use_id: "one" });
  await h.hook("PermissionRequest", { prompt_id: "next", tool_use_id: "two" });
  const both = await h.session.listQuestions();
  expect(both).toHaveLength(2);
  await h.boundary(ending);
  expect(await h.session.listQuestions()).toEqual(both);
  expect(h.session.status).toBe("blocked");
});

test.each([
  "Stop",
  "StopFailure",
] as const)("C-QUESTION-03 an old %s retires its question without declaring the newly submitted turn ready", async (ending) => {
  const h = await setup();
  await h.hook("UserPromptSubmit", { prompt_id: "prior", prompt: "prior" });
  await h.hook("PermissionRequest", { tool_use_id: "old" });
  await h.hook("UserPromptSubmit", { prompt_id: "next", prompt: "new native turn" });
  await h.boundary(ending, "prior");
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("running");
});

test.each([
  "Stop",
  "StopFailure",
  "banner",
] as const)("C-QUESTION-03 an unidentified %s ends a sole anonymous question", async (ending) => {
  const h = await setup();
  await h.hook("PermissionRequest", { tool_use_id: "only" });
  expect(await h.session.listQuestions()).toHaveLength(1);
  await h.boundary(ending);
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("ready");
});

test("C-QUESTION-03 an ambiguous rendered interruption cannot mark withdrawn requests ready", async () => {
  const h = await setup({ PermissionRequest: { AskUserQuestion: () => ({ behavior: "deny" }) } });
  await h.hook("PermissionRequest", { prompt_id: "prior", tool_use_id: "one" });
  await h.hook("PermissionRequest", { prompt_id: "next", tool_use_id: "two" });
  expect(h.session.status).toBe("running");
  await h.boundary("banner");
  expect(h.session.status).toBe("running");
});

test.each([
  "Stop",
  "StopFailure",
] as const)("C-QUESTION-03 a delayed anonymous %s preserves the successor's sole question and held input", async (ending) => {
  const h = await setup();
  await h.hook("UserPromptSubmit", { prompt_id: "prior", prompt: "prior" });
  await h.hook("PermissionRequest", { tool_use_id: "old" });
  await h.hook("PostToolUseFailure", { prompt_id: "prior", tool_use_id: "old", error: "rejected" });
  expect(await h.session.listQuestions()).toEqual([]);
  await h.hook("UserPromptSubmit", { prompt_id: "next", prompt: "next" });
  await h.hook("PermissionRequest", { tool_use_id: "new" });
  const questions = await h.session.listQuestions();
  expect(questions).toHaveLength(1);
  const send = h.session.sendMessage("held for next");
  void send.catch(() => undefined);
  await h.boundary(ending);
  expect(await h.session.listQuestions()).toEqual(questions);
  expect(h.session.status).toBe("blocked");
  expect(h.pty.writes).toEqual([]);
  await h.boundary(ending, "next");
  expect(await h.session.listQuestions()).toEqual([]);
});

test("C-QUESTION-03 a completed anonymous turn cannot claim the next question", async () => {
  const h = await setup();
  await h.hook("PermissionRequest", { tool_use_id: "old" });
  await h.boundary("Stop");
  expect(await h.session.listQuestions()).toEqual([]);
  await h.hook("PermissionRequest", { tool_use_id: "new" });
  const next = await h.session.listQuestions();
  expect(next).toHaveLength(1);
  await h.boundary("StopFailure");
  expect(await h.session.listQuestions()).toEqual(next);
});

test("C-QUESTION-03 an anonymous ending from a turn without questions cannot claim its successor", async () => {
  const h = await setup();
  await h.hook("UserPromptSubmit", { prompt_id: "prior", prompt: "first" });
  await h.hook("UserPromptSubmit", { prompt_id: "next", prompt: "second" });
  await h.hook("PermissionRequest", { tool_use_id: "question" });
  const next = await h.session.listQuestions();
  expect(next).toHaveLength(1);
  await h.boundary("StopFailure");
  expect(await h.session.listQuestions()).toEqual(next);
});
