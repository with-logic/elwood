/** Caller decisions bind to one Claude tool call, even when two pickers look alike (PRD §5.10). */
import { readFileSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
import { isClaudeHookInput } from "../../src/claude/validate/input.ts";
import { definitions, fixture, frame } from "../unit/questions/helpers.ts";
import { nativeQuestions } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);

const input = { questions: nativeQuestions };
const panel = fixture("questions");
const first = { tool_use_id: "A", prompt_id: "turn" };
const second = { tool_use_id: "B", prompt_id: "turn" };
const denied = { behavior: "deny" } as const;
const answered = { behavior: "allow", updatedInput: { answers: { Color: "Amber" } } } as const;
const rewritten = {
  behavior: "allow",
  updatedInput: {
    questions: nativeQuestions.map((question) => ({ ...question, header: "Changed header" })),
  },
} as const;

test.each([
  ["denial", denied],
  ["answer", answered],
  ["rewrite", rewritten],
] as const)("C-QUESTION-01 B’s permission %s cannot withdraw A’s identical picker", async (_, decision) => {
  const { hook, show, session } = await questionSession(input, {
    PermissionRequest: { AskUserQuestion: () => decision },
  });
  await hook("PreToolUse", first);
  await show(panel);
  const [original] = await session.listQuestions();
  expect(original).toBeDefined();
  await hook("PermissionRequest", second);
  await hook("PreToolUse", second);
  await hook("PostToolUseFailure", { ...second, error: "B ended" });
  await show(panel);
  expect(await session.listQuestions()).toEqual([original]);
  await hook("PostToolUse", { ...first, tool_response: {} });
  expect(await session.listQuestions()).toEqual([]);
});

test("C-QUESTION-01 a late permission denial cannot withdraw a replacement reusing the same ID", async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const { hook, show, session } = await questionSession(input, {
    PermissionRequest: {
      AskUserQuestion: async () => {
        started.resolve();
        await finish.promise;
        return denied;
      },
    },
  });
  const pending = hook("PermissionRequest", first);
  try {
    await started.promise;
    await hook("PostToolUseFailure", { ...first, error: "Old call ended" });
    await hook("PreToolUse", first);
  } finally {
    finish.resolve();
    await pending;
  }
  await show(panel);
  expect(await session.listQuestions()).toMatchObject([{ questions: definitions }]);
});

test.each([
  [false, rewritten],
  [true, { behavior: "allow", updatedInput: input }],
] as const)("C-QUESTION-01 a caller rewrite authorizes the original screen only when all fields agree, unchanged=%s", async (unchanged, decision) => {
  const { hook, show, session } = await questionSession(input, {
    PermissionRequest: { AskUserQuestion: () => decision },
  });
  await hook("PreToolUse", first);
  await hook("PermissionRequest", first);
  expect(await session.listQuestions()).toMatchObject(
    unchanged ? [{ questions: definitions }] : [],
  );
  if (!unchanged) expect(session.status).not.toBe("blocked");
  await show(panel);
  expect(await session.listQuestions()).toMatchObject(
    unchanged ? [{ questions: definitions }] : [],
  );
});

test.each([
  false,
  true,
])("C-QUESTION-01 captured ID-less permission and identified pre-tool share one picker, permission first=%s", async (permissionFirst) => {
  const capture: unknown = JSON.parse(
    readFileSync(
      new URL("../fixtures/claude-2.1.305/questions/hooks.json", import.meta.url),
      "utf8",
    ),
  );
  if (!(Array.isArray(capture) && capture.every(isClaudeHookInput)))
    throw new Error("Expected recorded Claude hook events");
  const [pre, permission, post] = capture;
  if (
    pre?.hook_event_name !== "PreToolUse" ||
    permission?.hook_event_name !== "PermissionRequest" ||
    post?.hook_event_name !== "PostToolUse"
  )
    throw new Error("Expected a complete Claude question recording");
  expect(Object.hasOwn(permission, "tool_use_id")).toBe(false);
  const { hook, show, session } = await questionSession(input);
  const replay = (event: typeof pre | typeof permission | typeof post) => {
    const { hook_event_name, session_id: _, cwd: __, ...recorded } = event;
    return hook(hook_event_name, recorded);
  };
  await show(frame("Waiting for Claude"));
  await replay(permissionFirst ? permission : pre);
  expect(await session.listQuestions()).toHaveLength(permissionFirst ? 1 : 0);
  await show(panel);
  const [original] = await session.listQuestions();
  expect(original).toBeDefined();
  await replay(permissionFirst ? pre : permission);
  await show(panel);
  expect(await session.listQuestions()).toEqual([original]);
  await replay(post);
  expect(await session.listQuestions()).toEqual([]);
});
