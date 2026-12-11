/** A Claude hook can withdraw an exposed API question before the picker repaints (C-QUESTION-03). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Each test calls the shared public-session assertions.
import { afterEach, expect, test } from "vitest";
import type { ClaudeHookHandlers } from "../../src/claude/hooks/index.ts";
import type { ElwoodQuestionEvent } from "../../src/core/questions/types.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);
const picker = fixture("freeform-questions");
type Phase = "PreToolUse" | "PermissionRequest";

async function published(
  phase: Phase,
  fields: Readonly<Record<string, unknown>>,
  hooks?: ClaudeHookHandlers,
) {
  const h = await questionSession(singleQuestionToolInput, hooks);
  await h.hook(phase, fields);
  await h.show(picker);
  const [original] = await h.session.listQuestions();
  expect(original).toBeDefined();
  const question = original!.questions[0]!;
  const events: ElwoodQuestionEvent[] = [];
  h.session.on("question", (event) => events.push(event));
  const expectWithdrawn = async () => {
    expect(events).toEqual([
      expect.objectContaining({ phase: "closed", reason: "unavailable", request: original }),
    ]);
    expect(await h.session.listQuestions()).toEqual([]);
    await expect(
      h.session.answerQuestions(original!.id, [
        { questionId: question.id, optionIds: [question.options[0]!.id] },
      ]),
    ).rejects.toMatchObject({ code: "question_not_found" });
    expect(h.pty.writes).toEqual([]);
  };
  return { ...h, original: original!, events, expectWithdrawn };
}

test("C-QUESTION-03 a competing hook withdraws an exposed ID before repaint and a survivor receives a fresh ID", async () => {
  const h = await published("PreToolUse", {});
  await h.hook("PreToolUse", { tool_use_id: "rival" });
  await h.expectWithdrawn();
  await h.hook("PostToolUseFailure", { tool_use_id: "rival", error: "Cancelled" });
  h.pty.emitData("\x1b[?25h");
  await h.session.terminal.settled();
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.pty.writes).toEqual([]);
  await h.show(picker);
  const [survivor] = await h.session.listQuestions();
  expect(survivor?.questions[0]?.prompt).toBe(h.original.questions[0]!.prompt);
  expect(survivor!.id).not.toBe(h.original.id);
  expect(h.events.map((event) => event.phase)).toEqual(["closed", "raised"]);
});

test("C-QUESTION-03 a new ID-less pre-tool call withdraws an identified picker's ID", async () => {
  const h = await published("PreToolUse", { tool_use_id: "first" });
  await h.hook("PreToolUse");
  await h.expectWithdrawn();
});

test.each([
  ["PreToolUse", "PermissionRequest"],
  ["PermissionRequest", "PreToolUse"],
] as const)("C-QUESTION-03 a fully anonymous %s followed by %s withdraws the original picker before repaint", async (first, second) => {
  const common = { prompt_id: "turn", transcript_path: "/same-transcript" };
  const h = await published(first, common);
  await h.hook(second, common);
  await h.expectWithdrawn();
});

test.each([
  ["PreToolUse", { tool_use_id: "known" }, "PermissionRequest", {}],
  ["PermissionRequest", {}, "PreToolUse", { tool_use_id: "known" }],
] as const)("C-QUESTION-03 a %s and its mixed-ID complementary phase on another transcript withdraw the old ID", async (first, firstIds, second, secondIds) => {
  const h = await published(first, { ...firstIds, transcript_path: "/first" });
  await h.hook(second, { ...secondIds, transcript_path: "/second" });
  await h.expectWithdrawn();
});

test("C-QUESTION-03 an ID-less permission with two already known owners withdraws their exposed picker", async () => {
  const entered = Promise.withResolvers<void>();
  const allow = Promise.withResolvers<{ behavior: "allow" }>();
  const h = await published(
    "PreToolUse",
    { tool_use_id: "first" },
    {
      PermissionRequest: {
        AskUserQuestion: () => {
          entered.resolve();
          return allow.promise;
        },
      },
    },
  );
  await h.hook("PreToolUse", { tool_use_id: "second" });
  expect(await h.session.listQuestions()).toEqual([h.original]);
  const mirror = h.hook("PermissionRequest");
  try {
    await entered.promise;
    await h.expectWithdrawn();
  } finally {
    allow.resolve({ behavior: "allow" });
    await mirror;
  }
});

test("C-QUESTION-03 an oversized prompt ID cannot establish that a separate hook shares a published picker", async () => {
  const h = await published("PreToolUse", { tool_use_id: "first", prompt_id: "turn" });
  await h.hook("PreToolUse", { prompt_id: "z".repeat(1025) });
  expect(await h.session.listQuestions()).toEqual([h.original]);
  expect(h.events).toEqual([]);
});
