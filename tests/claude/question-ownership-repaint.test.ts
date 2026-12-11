/** A Claude picker can receive answer keys only after a native paint for its current owner. */
import { afterEach, expect, test, vi } from "vitest";
import { claudeDialogInputGraceMs } from "../../src/claude/dialog-input-grace.ts";
import type { ElwoodQuestionRequest } from "../../src/core/questions/types.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

async function acceptFirstOption(
  h: Awaited<ReturnType<typeof questionSession>>,
  request: ElwoodQuestionRequest,
  toolUseId: string,
) {
  const question = request.questions[0]!;
  const offsetMs = Math.ceil(performance.now());
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  vi.advanceTimersByTime(offsetMs + claudeDialogInputGraceMs);
  const answer = h.session.answerQuestions(request.id, [
    { questionId: question.id, optionIds: [question.options[0]!.id] },
  ]);
  await vi.advanceTimersByTimeAsync(0);
  const writes = [...h.pty.writes];
  vi.useRealTimers();
  const answers = { [question.prompt]: "Brief (short)" };
  await h.hook("PostToolUse", {
    tool_use_id: toolUseId,
    tool_input: { ...singleQuestionToolInput, answers },
    tool_response: { answers },
  });
  await answer;
  return writes;
}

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
  expect(await acceptFirstOption(h, second!, "second")).toEqual(["\r"]);
  expect(await h.session.listQuestions()).toEqual([]);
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

  const offsetMs = Math.ceil(performance.now());
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  vi.advanceTimersByTime(offsetMs + claudeDialogInputGraceMs);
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
  await h.hook("PermissionRequest");
  expect(await acceptFirstOption(h, request!, "original")).toEqual(["\r"]);
});

async function resolveSurvivingMirror(
  paint: (
    h: Awaited<ReturnType<typeof questionSession>>,
    picker: ReturnType<typeof fixture>,
  ) => Promise<void>,
) {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<{ behavior: "allow" }>();
  const h = await questionSession(singleQuestionToolInput, {
    PermissionRequest: {
      AskUserQuestion: () => {
        entered.resolve();
        return decision.promise;
      },
    },
  });
  const picker = fixture("freeform-questions");
  await h.hook("PreToolUse", { tool_use_id: "survivor" });
  await h.show(picker);
  const [original] = await h.session.listQuestions();
  const mirror = h.hook("PermissionRequest", { tool_use_id: "survivor" });
  try {
    await entered.promise;
    await h.hook("PreToolUse", { tool_use_id: "rival" });
    await h.show(picker);
    await h.hook("PostToolUseFailure", { tool_use_id: "rival", error: "Cancelled" });
    await paint(h, picker);
  } finally {
    decision.resolve({ behavior: "allow" });
    await mirror;
  }
  return { h, picker, original };
}

test("C-QUESTION-03 settling a permission mirror can restore a survivor from its fresh native paint", async () => {
  const { h, original } = await resolveSurvivingMirror(async (h, picker) => {
    expect(await h.session.listQuestions()).toEqual([]);
    await h.show(picker);
    expect(await h.session.listQuestions()).toEqual([]);
  });
  expect(original).toBeDefined();
  const [restored] = await h.session.listQuestions();
  expect(restored).toBeDefined();
  expect(restored!.id).not.toBe(original!.id);
  expect(await acceptFirstOption(h, restored!, "survivor")).toEqual(["\r"]);
});

test("C-QUESTION-03 settling a permission mirror after cursor-only output leaves its survivor unavailable", async () => {
  const { h, picker } = await resolveSurvivingMirror(async (h) => {
    h.pty.emitData("\x1b[?25h");
    await h.session.terminal.settled();
  });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.pty.writes).toEqual([]);
  await h.show(picker);
  const [restored] = await h.session.listQuestions();
  expect(restored).toBeDefined();
  expect(await acceptFirstOption(h, restored!, "survivor")).toEqual(["\r"]);
});

test("C-QUESTION-03 a competing hook withdraws an exposed ID before repaint and a survivor receives a fresh ID", async () => {
  const h = await questionSession(singleQuestionToolInput);
  const picker = fixture("freeform-questions");
  await h.hook("PreToolUse");
  await h.show(picker);
  const [original] = await h.session.listQuestions();
  const question = original!.questions[0]!;
  const closed: string[] = [];
  h.session.on("question", (event) => {
    if (event.phase === "closed") closed.push(event.request.id);
  });
  await h.hook("PreToolUse", { tool_use_id: "rival" });
  expect(closed).toEqual([original!.id]);
  expect(await h.session.listQuestions()).toEqual([]);
  await expect(
    h.session.answerQuestions(original!.id, [
      { questionId: question.id, optionIds: [question.options[0]!.id] },
    ]),
  ).rejects.toMatchObject({ code: "question_not_found" });
  await h.hook("PostToolUseFailure", { tool_use_id: "rival", error: "Cancelled" });
  h.pty.emitData("\x1b[?25h");
  await h.session.terminal.settled();
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.pty.writes).toEqual([]);
  await h.show(picker);
  const [survivor] = await h.session.listQuestions();
  expect(survivor?.questions[0]?.prompt).toBe(question.prompt);
  expect(survivor!.id).not.toBe(original!.id);
  expect(closed).toEqual([original!.id]);
});
