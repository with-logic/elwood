/** Identified turn boundaries cannot clear an unidentified tool belonging to a successor (PRD §5.10). */
import { afterEach, expect, test } from "vitest";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { composer, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);
test.each([
  "Stop",
  "StopFailure",
])("C-QUESTION-03 %s uses the live submit ID for questions without prompt metadata", async (ending) => {
  const h = await questionSession(singleQuestionToolInput, undefined, "native");
  await h.hook("UserPromptSubmit", { prompt_id: "current", prompt: "Ask me a question" });
  await h.hook("PermissionRequest");
  const [question] = await h.session.listQuestions();
  expect(question).toBeDefined();
  await h.hook(ending, { prompt_id: "previous", error: "rate_limit" });
  expect(await h.session.listQuestions()).toEqual([question]);
  expect(h.session.status).toBe("blocked");
  await h.hook(ending, { prompt_id: "current", error: "rate_limit" });
  expect(await h.session.listQuestions()).toEqual([]);
});

test.each([
  "Stop",
  "StopFailure",
])("C-QUESTION-03 a delayed %s with a reused prompt ID preserves the successor's question and queued message", async (ending) => {
  const h = await questionSession(singleQuestionToolInput);
  h.pty.emitData(`\x1b[2J\x1b[H${claudeTty(composer().text)}`);
  await h.session.terminal.settled();
  await h.session.sendMessage("first");
  await h.hook("UserPromptSubmit", { prompt_id: "reused", prompt: "first" });
  await h.hook("PermissionRequest", { prompt_id: "reused", tool_use_id: "older" });
  await h.hook("StopFailure", { prompt_id: "reused", error: "rate_limit" });
  expect(await h.session.listQuestions()).toEqual([]);

  await h.session.sendMessage("second");
  await h.hook("UserPromptSubmit", { prompt_id: "reused", prompt: "second" });
  await h.hook("PermissionRequest", { prompt_id: "reused", tool_use_id: "later" });
  const questions = await h.session.listQuestions();
  expect(questions).toHaveLength(1);
  const queued = h.session.sendMessage("held");
  void queued.catch(() => undefined);
  const submitted = ["\x1b[200~first\x1b[201~", "\r", "\x1b[200~second\x1b[201~", "\r"];

  await h.hook(ending, { prompt_id: "reused", error: "rate_limit", stop_hook_active: false });
  expect(await h.session.listQuestions()).toEqual(questions);
  expect(h.session.status).toBe("blocked");
  expect(h.pty.writes).toEqual(submitted);
  await h.hook("PostToolUseFailure", {
    prompt_id: "reused",
    tool_use_id: "later",
    error: "rejected",
    is_interrupt: true,
  });
  expect(await h.session.listQuestions()).toEqual([]);
  h.pty.emitData(`\x1b[2J\x1b[H${claudeTty(composer().text)}`);
  await h.session.terminal.settled();
  await queued;
  expect(h.pty.writes).toEqual([...submitted, "\x1b[200~held\x1b[201~", "\r"]);
});
