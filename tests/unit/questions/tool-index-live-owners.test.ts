/** Native results must identify one live generation without claiming an earlier call (PRD §5.10). */
import { expect, test } from "vitest";
import { questionHookByteLimit } from "../../../src/claude/questions/hook-budget.ts";
import { ClaudeQuestionHooks } from "../../../src/claude/questions/hook-store.ts";
import { QuestionNotificationErrors } from "../../../src/core/questions/notification-errors.ts";
import { registry } from "./helpers.ts";
import { nativeHook, nativeQuestions, singleQuestionToolInput } from "./lifecycle-helpers.ts";

function hooks() {
  return new ClaudeQuestionHooks(registry(), new QuestionNotificationErrors());
}

test("a completion can use definitions to distinguish concurrent generations of one tool ID", () => {
  const store = hooks();
  const first = store.beginHook(nativeHook("PreToolUse", { prompt_id: "first" }).raw, undefined);
  const second = store.beginHook(
    nativeHook("PreToolUse", { prompt_id: "second", tool_input: singleQuestionToolInput }).raw,
    undefined,
  );
  expect(first.created).toBeDefined();
  expect(second.created?.nativeKey).not.toBe("native");
  expect(store.toolIndex.find("native", undefined)).toBeUndefined();
  expect(store.toolIndex.find("native", undefined, nativeQuestions)).toBe(first.created);
  expect(store.toolIndex.find("native", undefined, singleQuestionToolInput.questions)).toBe(
    second.created,
  );
  expect(store.toolIndex.find("native", undefined, [])).toBeUndefined();
});

test("a learned transcript path consumes the live budget and overflow records the previous owner", () => {
  const store = hooks();
  const previous = nativeHook("PreToolUse", { prompt_id: "old" });
  store.beginHook(previous.raw, undefined);
  const oversizedMirror = nativeHook("PermissionRequest", {
    tool_use_id: undefined,
    prompt_id: "old",
    transcript_path: "x".repeat(questionHookByteLimit),
  });
  expect(store.beginHook(oversizedMirror.raw, undefined).targets).toEqual([]);
  expect(store.overflowed).toBe(true);
  store.reset();
  const successor = store.beginHook(
    nativeHook("PreToolUse", { prompt_id: "new" }).raw,
    undefined,
  ).created;
  expect(successor).toBeDefined();
  expect(store.toolIndex.find("native", undefined)).toBeUndefined();
  expect(store.toolIndex.find("native", "new")).toBe(successor);
});

test("removing a stale generation cannot delete its replacement or erase replay evidence", () => {
  const store = hooks();
  const previous = store.beginHook(nativeHook().raw, undefined).created!;
  const current = store.beginHook(
    nativeHook("PreToolUse", { tool_input: singleQuestionToolInput }).raw,
    undefined,
  ).created;
  expect(current?.nativeKey).toBe(previous.nativeKey);
  store.remove(previous);
  expect(store.candidates.get(previous.nativeKey)).toBe(current);
  expect(store.toolIndex.find("native", undefined, nativeQuestions)).toBeUndefined();
  expect(store.toolIndex.find("native", undefined, singleQuestionToolInput.questions)).toBe(
    current,
  );
});
