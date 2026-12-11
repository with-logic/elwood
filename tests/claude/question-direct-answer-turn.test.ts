/** A permission dialog cannot release queued input owned by a directly answered turn (PRD §5.10). */
import { afterEach, expect, test, vi } from "vitest";
import { delivery, heldMessage } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { questionTurnSession } from "./question-turn-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test.each([
  "Stop",
  "StopFailure",
  "rendered end",
] as const)("C-QUESTION-03 an independent permission dialog cannot release a directly answered turn before its %s", async (ending) => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const answers = { "Which test note?": "Brief (short)" };
  const h = await questionTurnSession({
    PermissionRequest: {
      AskUserQuestion: async () => {
        entered.resolve();
        await release.promise;
        return { behavior: "allow", updatedInput: { answers } };
      },
    },
  });
  await h.idle();
  await h.session.waitForStatus((status) => status === "ready");
  const owner = { prompt_id: "turn", tool_use_id: "ask" };
  const permission = h.hook("PermissionRequest", owner);
  await entered.promise;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const sent = h.session.sendMessage(heldMessage);
  void sent.catch(() => undefined);
  try {
    h.pty.emitData(
      "\x1b[2J\x1b[HDo you want to run this tool?\r\n❯ 1. Yes\r\n  2. No\r\nEsc to cancel",
    );
    await vi.advanceTimersByTimeAsync(100);
    await h.session.terminal.settled();
    expect(h.session.status).toBe("blocked");
  } finally {
    release.resolve();
    await permission;
  }
  await h.hook("PostToolUse", { ...owner, tool_response: { answers } });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.pty.writes).toEqual([]);
  const idle = h.idle();
  await vi.advanceTimersByTimeAsync(1_000);
  await idle;
  expect(h.pty.writes).toEqual([]);
  expect(h.session.status).toBe("running");
  await h.end("Stop", "another-turn");
  expect(h.session.status).toBe("running");
  expect(h.pty.writes).toEqual([]);
  if (ending === "rendered end") {
    h.pty.emitData("\x1b[2J\x1b[H❯ \r\n  ⏵⏵ bypass permissions · esc to interrupt · ← for agents");
    await vi.advanceTimersByTimeAsync(100);
    await h.session.terminal.settled();
    const endFrame = h.idle();
    await vi.advanceTimersByTimeAsync(100);
    await endFrame;
  } else await h.end(ending, "turn");
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(h.pty.writes).toEqual(delivery);
});
