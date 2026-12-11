/** A discarded Claude question binding still holds a queued message through its caller's reply. */
import { afterEach, expect, test, vi } from "vitest";
import { questionHookByteLimit } from "../../src/claude/questions/hook-budget.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { composer, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);

test("C-QUESTION-01 an overflowed hook cannot release another caller's queued message", async () => {
  const started = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;
  const finish = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;
  let calls = 0;
  const h = await questionSession(singleQuestionToolInput, {
    PreToolUse: {
      AskUserQuestion: async () => {
        const i = calls++;
        started[i]!.resolve();
        await finish[i]!.promise;
      },
    },
  });
  const paintIdle = async () => {
    h.pty.emitData(`\x1b]0;Claude Code\x07\x1b[2J\x1b[H${claudeTty(composer().text)}`);
    await h.session.terminal.settled();
  };
  await paintIdle();
  await expect.poll(() => h.session.status).toBe("ready");
  const first = h.hook("PreToolUse", {
    tool_input: {
      questions: [
        { ...singleQuestionToolInput.questions[0], question: "x".repeat(questionHookByteLimit) },
      ],
    },
  });
  await started[0].promise;
  const second = h.hook("PreToolUse", { tool_use_id: "after-overflow" });
  try {
    await started[1].promise;
    h.pty.emitData("\x1b]0;◐ Claude Code\x07");
    await h.session.terminal.settled();
    await paintIdle();
    expect(h.session.statusDecisions().at(-1)).toMatchObject({
      evidence: "rendered_turn_ended",
      to: "ready",
    });
    finish[0].resolve();
    await first;
    await paintIdle();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const writer = h.session.sendMessage("held for both callbacks");
    void writer.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await h.session.listQuestions()).toEqual([]);
    expect(h.pty.writes).toEqual([]);
    finish[1].resolve();
    await second;
    const repaint = paintIdle();
    await vi.advanceTimersByTimeAsync(1_000);
    await repaint;
    await vi.advanceTimersByTimeAsync(1_000);
    await writer;
    expect(h.pty.writes).toEqual(["\x1b[200~held for both callbacks\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    for (const outcome of finish) outcome.resolve();
    await Promise.all([first, second]);
  }
});
