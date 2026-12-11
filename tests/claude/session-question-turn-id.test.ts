/** Identified turn boundaries cannot clear an unidentified tool belonging to a successor (PRD §5.10). */
import { afterEach, expect, test } from "vitest";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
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
