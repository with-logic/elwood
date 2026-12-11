/** A caller hook keeps authority over a published question throughout every answer write (C-QUESTION-03). */
import { afterEach, expect, test, vi } from "vitest";
import { fixture, frame } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test.each([
  "untouched",
  "staged",
] as const)("C-QUESTION-03 a late permission decision prevents the next physical key for a %s answer", async (state) => {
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
  const staged = state === "staged";
  const answer = () =>
    h.session.answerQuestions(
      request!.id,
      [
        {
          questionId: question.id,
          optionIds: [question.options[staged ? 1 : 0]!.id],
        },
      ],
      { timeoutMs: 7_000 },
    );
  const answering = staged ? answer() : undefined;
  await vi.advanceTimersByTimeAsync(1_500);
  expect(h.pty.writes).toEqual(staged ? ["\x1b[B"] : []);
  const mirror = h.hook("PermissionRequest");
  try {
    await entered.promise;
    const attempt = answering ?? answer();
    const failure = attempt.catch((error: unknown) => error);
    if (staged) {
      const rendered = h.show(
        frame(initial.text.replace("❯ 1.", "  1.").replace("  2. Detailed", "❯ 2. Detailed")),
      );
      await vi.advanceTimersByTimeAsync(100);
      await rendered;
    }
    await vi.advanceTimersByTimeAsync(7_000);
    expect(await failure).toMatchObject({
      code: "question_answer_failed",
      details: { category: "adapter", state },
    });
    expect(h.pty.writes).toEqual(staged ? ["\x1b[B"] : []);
    expect(await h.session.listQuestions()).toEqual(staged ? [] : [request]);
  } finally {
    decision.resolve({ behavior: "deny" });
    await mirror;
  }
  expect(await h.session.listQuestions()).toEqual([]);
});
