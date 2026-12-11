/** Missing-ending recovery must honor bridge calls whose metadata exceeded the question budget. */
import { afterEach, expect, test, vi } from "vitest";
import { questionHookByteLimit } from "../../src/claude/questions/hook-budget.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { delivery, recoverySession } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test("C-QUESTION-03 verified idle cannot expire a live question while an over-budget caller is undecided", async () => {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const h = await recoverySession({
    PreToolUse: {
      AskUserQuestion: async () => {
        entered.resolve();
        await finish.promise;
      },
    },
  });
  const oversized = h.hook("PreToolUse", {
    tool_use_id: "over-budget",
    tool_input: {
      questions: [
        { ...singleQuestionToolInput.questions[0], question: "x".repeat(questionHookByteLimit) },
      ],
    },
  });
  try {
    await entered.promise;
    h.startClock();
    // The composer clears the opaque overflow so another question can fit while its caller waits.
    await h.paint();
    await h.hook("PermissionRequest", { tool_use_id: "retained" });
    const sent = h.queue();
    await h.paint();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(h.warnings.map(({ code }) => code)).toEqual(["question_automation_disabled"]);
    expect(h.pty.writes).toEqual([]);

    finish.resolve();
    await oversized;
    await h.paint();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(h.warnings.map(({ code }) => code)).toEqual([
      "question_automation_disabled",
      "question_end_unconfirmed",
    ]);
    expect(h.pty.writes).toEqual(delivery);
    await sent;
  } finally {
    finish.resolve();
    await oversized;
  }
});
