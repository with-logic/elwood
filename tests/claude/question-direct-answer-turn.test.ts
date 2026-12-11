/** A permission dialog cannot release queued input owned by a directly answered turn (PRD §5.10). */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeQuestionsSession } from "../../src/claude/session/questions.ts";
import { claudeWorking } from "../fixtures/owned-turn/composer.ts";
import { delivery, heldMessage } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { questionTurnSession } from "./question-turn-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

type Replay = Awaited<ReturnType<typeof questionTurnSession>>;

async function renderTurnEnd(h: Replay): Promise<void> {
  h.pty.emitData(claudeWorking);
  await vi.advanceTimersByTimeAsync(100);
  await h.session.terminal.settled();
  const endFrame = h.idle();
  await vi.advanceTimersByTimeAsync(100);
  await endFrame;
}

test.each([
  { name: "Stop", end: (h: Replay) => h.end("Stop", "turn"), events: ["ready"] },
  {
    name: "StopFailure",
    end: (h: Replay) => h.end("StopFailure", "turn"),
    events: ["turn_failure", "ready"],
  },
  { name: "rendered end", end: renderTurnEnd, events: ["ready"] },
])("C-QUESTION-03 an independent permission dialog cannot release a directly answered turn before its $name", async ({
  end,
  events,
}) => {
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
  // Untagged lifecycle evidence has no question owner, even after the dialog clears.
  if (!(h.session instanceof ClaudeQuestionsSession)) throw new Error("Missing Claude session");
  expect(h.session.submitEvidence("hook_turn_ended").reason).toContain(
    "Awaiting the directly answered Claude turn",
  );
  await h.end("Stop", "another-turn");
  expect(h.session.status).toBe("running");
  expect(h.pty.writes).toEqual([]);
  const order: string[] = [];
  h.session.on("activity", ({ kind }) => {
    if (kind === "turn_failure") order.push(kind);
  });
  h.session.on("status", ({ status }) => {
    if (status === "ready") order.push(status);
  });
  const write = h.pty.write.bind(h.pty);
  vi.spyOn(h.pty, "write").mockImplementation((data) => {
    order.push(String(data));
    write(data);
  });
  await end(h);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(order).toEqual([...events, ...delivery]);
  expect(h.pty.writes).toEqual(delivery);
});

test("C-QUESTION-03 a direct subagent answer leaves the parent queue writable before child Stop", async () => {
  const answers = { "Which test note?": "Brief (short)" };
  const answer = vi.fn(() => ({ behavior: "allow" as const, updatedInput: { answers } }));
  const h = await questionTurnSession({ PermissionRequest: { AskUserQuestion: answer } });
  await h.idle();
  await h.session.waitForStatus((status) => status === "ready");
  const owner = { agent_id: "child", prompt_id: "child-turn", tool_use_id: "child-ask" };
  await h.hook("PermissionRequest", owner);
  expect(answer).toHaveBeenCalledOnce();
  await h.hook("PostToolUse", { ...owner, tool_response: { answers } });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const sent = h.session.sendMessage(heldMessage);
  void sent.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.pty.writes).toEqual(delivery);
  await sent;
});
