/** A question published by the permission hook still needs its own painted picker before input. */
import { afterEach, expect, test, vi } from "vitest";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test("C-QUESTION-06 an answer started before paint waits for the matching picker, input grace and acknowledgement", async () => {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<undefined>();
  const h = await questionSession(
    singleQuestionToolInput,
    {
      PreToolUse: {
        AskUserQuestion: () => {
          entered.resolve();
          return decision.promise;
        },
      },
    },
    "owner",
  );
  await h.hook("PermissionRequest");
  const [request] = await h.session.listQuestions();
  const question = request?.questions[0];
  const option = question?.options[0];
  if (!(request && question && option)) throw new Error("Missing hook-published question");
  // This picker arrived while the mirrored caller still owned the input decision.
  const mirror = h.hook("PreToolUse");
  try {
    await entered.promise;
    await h.show(fixture("freeform-questions"));
  } finally {
    decision.resolve(undefined);
    await mirror;
  }
  h.pty.emitData("\x1b[?25h");
  await h.session.terminal.settled();
  expect(await h.session.listQuestions()).toEqual([request]);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const answer = h.session.answerQuestions(
    request.id,
    [{ questionId: question.id, optionIds: [option.id] }],
    { timeoutMs: 15_000 },
  );
  const settled = vi.fn();
  void answer.then(settled, settled);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(h.pty.writes).toEqual([]);
  const unrelated = h.show(fixture("questions"));
  await vi.advanceTimersByTimeAsync(2_000);
  await unrelated;
  expect(h.pty.writes).toEqual([]);

  const matching = h.show(fixture("freeform-questions"));
  await vi.advanceTimersByTimeAsync(100);
  await matching;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.pty.writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(500);
  expect(h.pty.writes).toEqual(["\r"]);
  const answers = { [question.prompt]: option.label };
  const completed = {
    tool_input: { ...singleQuestionToolInput, answers },
    tool_response: { answers },
  };
  await h.hook("PostToolUse", { ...completed, tool_use_id: "other" });
  expect(settled).not.toHaveBeenCalled();
  expect(await h.session.listQuestions()).toEqual([request]);
  await h.hook("PostToolUse", completed);
  await expect(answer).resolves.toBeUndefined();
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.pty.writes).toEqual(["\r"]);
});
