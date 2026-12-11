/** Live Claude hook phases can describe separate native invocations (PRD §5.10). */
import { afterEach, expect, test } from "vitest";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);
const picker = fixture("freeform-questions");

test.each([
  ["PreToolUse", "PermissionRequest"],
  ["PermissionRequest", "PreToolUse"],
] as const)("C-QUESTION-01 an anonymous %s and identical anonymous %s retain separate owners", async (first, second) => {
  const { hook, show, session, pty } = await questionSession(singleQuestionToolInput);
  await hook(first, { prompt_id: "same-turn" });
  await show(picker);
  const [original] = await session.listQuestions();
  expect(original).toBeDefined();
  await hook(second, { prompt_id: "same-turn" });
  expect(await session.listQuestions()).toEqual([]);
  const question = original!.questions[0]!;
  await expect(
    session.answerQuestions(original!.id, [
      {
        questionId: question.id,
        optionIds: [question.options[0]!.id],
      },
    ]),
  ).rejects.toMatchObject({ code: "question_not_found" });
  await hook("PostToolUseFailure", { prompt_id: "same-turn", error: "Ambiguous native failure" });
  await show(picker);
  expect(await session.listQuestions()).toEqual([]);
  expect(pty.writes).toEqual([]);
});

test.each([
  ["PreToolUse", { tool_use_id: "native" }, "PermissionRequest", {}],
  ["PermissionRequest", {}, "PreToolUse", { tool_use_id: "native" }],
] as const)("C-QUESTION-01 a %s and its identical complementary hook on a different transcript have separate owners", async (first, firstIds, second, secondIds) => {
  const { hook, show, session, pty } = await questionSession(singleQuestionToolInput);
  await hook(first, { ...firstIds, transcript_path: "/different-transcript-A" });
  await show(picker);
  const [original] = await session.listQuestions();
  expect(original).toBeDefined();
  await hook(second, { ...secondIds, transcript_path: "/different-transcript-B" });
  expect(await session.listQuestions()).toEqual([]);
  const question = original!.questions[0]!;
  await expect(
    session.answerQuestions(original!.id, [
      {
        questionId: question.id,
        optionIds: [question.options[0]!.id],
      },
    ]),
  ).rejects.toMatchObject({ code: "question_not_found" });
  expect(pty.writes).toEqual([]);
});

test.each([
  ["PreToolUse", { tool_use_id: "native" }, "PermissionRequest", {}],
  ["PermissionRequest", {}, "PreToolUse", { tool_use_id: "native" }],
] as const)("C-QUESTION-01 a %s and its mixed-ID mirror on the same known transcript keep the same request", async (first, firstIds, second, secondIds) => {
  const { hook, show, session } = await questionSession(singleQuestionToolInput);
  await hook(first, { ...firstIds, transcript_path: "/same-transcript" });
  await show(picker);
  const [original] = await session.listQuestions();
  expect(original).toBeDefined();
  await hook(second, { ...secondIds, transcript_path: "/same-transcript" });
  expect(await session.listQuestions()).toEqual([original]);
  await show(picker);
  expect(await session.listQuestions()).toEqual([original]);
});
