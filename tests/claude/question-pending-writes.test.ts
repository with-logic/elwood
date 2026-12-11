/** A caller hook keeps authority over a published question throughout every answer write (C-QUESTION-03). */
import { afterEach, expect, test, vi } from "vitest";
import { fixture, frame } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

async function publishedQuestionWithPendingPermission() {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<{ behavior: "deny" }>();
  const h = await questionSession(
    singleQuestionToolInput,
    {
      PermissionRequest: {
        AskUserQuestion: () => {
          entered.resolve();
          return decision.promise;
        },
      },
    },
    "native",
  );
  await h.hook("PreToolUse");
  const initial = fixture("freeform-questions");
  await h.show(initial);
  const elapsed = Math.ceil(performance.now());
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  vi.advanceTimersByTime(elapsed);
  const [request] = await h.session.listQuestions();
  const question = request!.questions[0]!;
  const answer = (option: number) =>
    h.session.answerQuestions(
      request!.id,
      [{ questionId: question.id, optionIds: [question.options[option]!.id] }],
      { timeoutMs: 7_000 },
    );
  return { h, initial, request, entered, decision, answer };
}

test("C-QUESTION-03 a pending permission decision prevents the first answer key", async () => {
  const { h, request, entered, decision, answer } = await publishedQuestionWithPendingPermission();
  await vi.advanceTimersByTimeAsync(1_500);
  const mirror = h.hook("PermissionRequest");
  try {
    await entered.promise;
    await expect(answer(0)).rejects.toMatchObject({
      code: "question_answer_failed",
      details: { category: "adapter", state: "untouched" },
    });
    expect(h.pty.writes).toEqual([]);
    expect(await h.session.listQuestions()).toEqual([request]);
  } finally {
    decision.resolve({ behavior: "deny" });
    await mirror;
  }
  expect(await h.session.listQuestions()).toEqual([]);
});

test("C-QUESTION-03 a pending permission decision prevents Enter after navigation", async () => {
  const { h, initial, entered, decision, answer } = await publishedQuestionWithPendingPermission();
  const failure = answer(1).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(h.pty.writes).toEqual(["\x1b[B"]);
  const mirror = h.hook("PermissionRequest");
  try {
    await entered.promise;
    const render = h.show(
      frame(initial.text.replace("❯ 1.", "  1.").replace("  2. Detailed", "❯ 2. Detailed")),
    );
    await vi.advanceTimersByTimeAsync(100);
    await render;
    await vi.advanceTimersByTimeAsync(7_000);
    expect(await failure).toMatchObject({
      code: "question_answer_failed",
      details: { category: "adapter", state: "staged" },
    });
    expect(h.pty.writes).toEqual(["\x1b[B"]);
    expect(await h.session.listQuestions()).toEqual([]);
  } finally {
    decision.resolve({ behavior: "deny" });
    await mirror;
  }
});

test("C-QUESTION-03 identical ID-less pre-tool invocations cannot share answer keys after both decisions settle", async () => {
  const h = await questionSession(singleQuestionToolInput);
  await h.hook("PreToolUse");
  const picker = fixture("freeform-questions");
  await h.show(picker);
  const [request] = await h.session.listQuestions();
  const question = request!.questions[0]!;
  await h.hook("PreToolUse");
  const offset = Math.ceil(performance.now());
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  vi.advanceTimersByTime(offset + 1_500);
  const answering = h.session.answerQuestions(
    request!.id,
    [{ questionId: question.id, optionIds: [question.options[0]!.id] }],
    { timeoutMs: 7_000 },
  );
  const failure = answering.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(7_000);
  expect(h.pty.writes).toEqual([]);
  expect(await failure).toMatchObject({
    code: "question_answer_failed",
    details: { category: "adapter", state: "untouched" },
  });

  vi.useRealTimers();
  await h.show(picker);
  expect(await h.session.listQuestions()).toEqual([]);
  await h.hook("PostToolUseFailure", { error: "Ambiguous completion" });
  await h.show(picker);
  expect(await h.session.listQuestions()).toEqual([]);
});

test("C-QUESTION-03 closing a rival cannot authorize a successor from the previous picker paint", async () => {
  const h = await questionSession(singleQuestionToolInput);
  const picker = fixture("freeform-questions");
  await h.hook("PreToolUse", { tool_use_id: "first" });
  await h.show(picker);
  const [first] = await h.session.listQuestions();
  expect(first).toBeDefined();
  await h.hook("PreToolUse", { tool_use_id: "second" });
  await h.show(picker);
  expect(await h.session.listQuestions()).toEqual([]);
  await h.hook("PostToolUseFailure", { tool_use_id: "first", error: "Cancelled" });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.pty.writes).toEqual([]);
  h.pty.emitData("\x1b[?25h");
  await h.session.terminal.settled();
  expect(await h.session.listQuestions()).toEqual([]);
  await h.show(picker);
  const [second] = await h.session.listQuestions();
  expect(second).toBeDefined();
  expect(second!.id).not.toBe(first!.id);
});

test("C-QUESTION-03 an already published request cannot send Enter after its rival closes without a repaint", async () => {
  const h = await questionSession(singleQuestionToolInput);
  await h.hook("PreToolUse", { tool_use_id: "original" });
  const picker = fixture("freeform-questions");
  await h.show(picker);
  const [request] = await h.session.listQuestions();
  const question = request!.questions[0]!;
  await h.hook("PreToolUse", { tool_use_id: "rival" });
  await h.hook("PostToolUseFailure", { tool_use_id: "rival", error: "Cancelled" });
  expect(await h.session.listQuestions()).toEqual([request]);

  const offset = Math.ceil(performance.now());
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  vi.advanceTimersByTime(offset + 1_500);
  const attempt = h.session.answerQuestions(request!.id, [
    { questionId: question.id, optionIds: [question.options[0]!.id] },
  ]);
  await expect(attempt).rejects.toMatchObject({
    code: "question_answer_failed",
    details: { category: "adapter", state: "untouched" },
  });
  expect(h.pty.writes).toEqual([]);
});

test("C-QUESTION-03 a settled permission mirror keeps its already published picker answerable", async () => {
  const h = await questionSession(singleQuestionToolInput);
  await h.hook("PreToolUse", { tool_use_id: "original" });
  await h.show(fixture("freeform-questions"));
  const [request] = await h.session.listQuestions();
  const question = request!.questions[0]!;
  await h.hook("PermissionRequest");
  const offset = Math.ceil(performance.now());
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  vi.advanceTimersByTime(offset + 1_500);
  const answer = h.session.answerQuestions(request!.id, [
    { questionId: question.id, optionIds: [question.options[0]!.id] },
  ]);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.pty.writes).toEqual(["\r"]);
  vi.useRealTimers();
  const answers = { [question.prompt]: "Brief (short)" };
  await h.hook("PostToolUse", {
    tool_use_id: "original",
    tool_input: { ...singleQuestionToolInput, answers },
    tool_response: { answers },
  });
  await answer;
});
