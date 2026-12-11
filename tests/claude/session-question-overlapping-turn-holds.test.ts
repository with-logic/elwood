/** An older Claude turn ending and its late caller decision cannot deliver a newer turn’s input. */
import { afterEach, expect, test, vi } from "vitest";
import { questionHookByteLimit } from "../../src/claude/questions/hook-budget.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { delivery, heldMessage, idleFrame } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { questionTurnSession } from "./question-turn-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test.each([
  ["Stop", false],
  ["StopFailure", false],
  ["Stop", true],
  ["StopFailure", true],
] as const)("C-QUESTION-03 %s and late old denial preserve a newer pending hook and queued message, overflow=%s", async (ending, oversized) => {
  const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;
  const finish = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;
  let index = 0;
  const h = await questionTurnSession({
    PreToolUse: {
      AskUserQuestion: async () => {
        const call = index++;
        entered[call]!.resolve();
        await finish[call]!.promise;
        return call === 0 ? { permissionDecision: "deny" } : undefined;
      },
    },
  });
  await h.idle();
  const first = h.hook("PreToolUse", { tool_use_id: "first", prompt_id: "old" });
  await entered[0].promise;
  const latest = { tool_use_id: "second", prompt_id: "new" };
  const second = h.hook("PreToolUse", {
    ...latest,
    ...(oversized
      ? {
          tool_input: {
            questions: [
              {
                ...singleQuestionToolInput.questions[0],
                question: "x".repeat(questionHookByteLimit),
              },
            ],
          },
        }
      : {}),
  });
  try {
    await entered[1].promise;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const paintIdle = async () => {
      h.pty.emitData(idleFrame);
      await vi.advanceTimersByTimeAsync(100);
      await h.session.terminal.settled();
    };
    const send = h.session.sendMessage(heldMessage);
    void send.catch(() => undefined);
    await h.end(ending, "old");
    await h.hook("PostToolUseFailure", {
      ...latest,
      error: "second tool closed before its caller settled",
    });
    await paintIdle();
    expect(h.pty.writes).toEqual([]);
    finish[0].resolve();
    await first;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.pty.writes).toEqual([]);
    finish[1].resolve();
    await second;
    await paintIdle();
    await vi.advanceTimersByTimeAsync(1_000);
    // Completing the question leaves its enclosing native turn running.
    expect(h.pty.writes).toEqual([]);
    await h.end(ending, "new");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.pty.writes).toEqual(delivery);
    await send;
  } finally {
    finish[0].resolve();
    finish[1].resolve();
    await Promise.all([first, second]);
  }
});
