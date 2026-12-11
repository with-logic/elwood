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
  const { hook, show, session } = await questionSession(singleQuestionToolInput);
  await hook(first, { prompt_id: "same-turn" });
  await show(picker);
  const [original] = await session.listQuestions();
  expect(original).toBeDefined();
  await hook(second, { prompt_id: "same-turn" });
  await show(picker);
  expect(await session.listQuestions()).toEqual([]);
  await hook("PostToolUseFailure", { prompt_id: "same-turn", error: "Ambiguous native failure" });
  await show(picker);
  expect(await session.listQuestions()).toEqual([]);
});

test.each([
  ["PreToolUse", { tool_use_id: "native" }, "PermissionRequest", {}, "/different-transcript-B"],
  ["PermissionRequest", {}, "PreToolUse", { tool_use_id: "native" }, "/different-transcript-A"],
] as const)("C-QUESTION-01 a %s and its identical complementary hook on a different transcript have separate owners", async (first, firstIds, second, secondIds, survivingTranscript) => {
  const { hook, show, session } = await questionSession(singleQuestionToolInput);
  await hook(first, { ...firstIds, transcript_path: "/different-transcript-A" });
  await show(picker);
  const [original] = await session.listQuestions();
  expect(original).toBeDefined();
  await hook(second, { ...secondIds, transcript_path: "/different-transcript-B" });
  await show(picker);
  expect(await session.listQuestions()).toEqual([]);
  await hook("PostToolUseFailure", { tool_use_id: "native", error: "Identified call ended" });
  await show(picker);
  const survivors = await session.listQuestions();
  expect(survivors).toHaveLength(1);
  await hook("PostToolUseFailure", { tool_use_id: "native", error: "Repeated identified ending" });
  expect(await session.listQuestions()).toEqual(survivors);
  await hook("PostToolUseFailure", {
    transcript_path: survivingTranscript,
    error: "ID-less call ended",
  });
  expect(await session.listQuestions()).toEqual([]);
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
