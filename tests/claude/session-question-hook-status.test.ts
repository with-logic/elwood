/** Hook-driven questions hold delivery until the caller and the native CLI agree (PRD §5.10). */
import { afterEach, expect, test } from "vitest";
import type { ElwoodQuestionEvent } from "../../src/index.ts";
import { fixture } from "../unit/questions/helpers.ts";
import {
  expectedSingleQuestionRequest,
  singleQuestionToolInput,
} from "../unit/questions/lifecycle-helpers.ts";
import { delivery, heldMessage, idleFrame } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";
import {
  directAnswer,
  pendingPreToolSession,
  questionTurnSession,
} from "./question-turn-helpers.ts";

afterEach(disposeQuestionSessions);

test("C-QUESTION-06 permission settlement publishes one question before paint and Stop releases its queued input", async () => {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const h = await questionTurnSession({
    PermissionRequest: {
      AskUserQuestion: async () => {
        entered.resolve();
        await finish.promise;
      },
    },
  });
  const events: ElwoodQuestionEvent[] = [];
  h.session.on("question", (event) => events.push(event));
  await h.hook("PreToolUse", { tool_use_id: "owner", prompt_id: "turn" });
  expect(h.session.status).toBe("blocked");
  expect(await h.session.listQuestions()).toEqual([]);
  const permission = h.hook("PermissionRequest", { prompt_id: "turn" });
  try {
    await entered.promise;
    const sent = h.session.sendMessage(heldMessage);
    void sent.catch(() => undefined);
    expect(await h.session.listQuestions()).toEqual([]);
    expect(events).toEqual([]);
    expect(h.session.status).toBe("blocked");
    expect(h.pty.writes).toEqual([]);
    finish.resolve();
    await permission;
    const requests = await h.session.listQuestions();
    expect(requests).toMatchObject([expectedSingleQuestionRequest]);
    const [request] = requests;
    expect(h.session.status).toBe("blocked");
    await h.show(fixture("freeform-questions"));
    expect(events).toEqual([expect.objectContaining({ phase: "raised", request })]);
    await h.end("Stop", "turn");
    expect(await h.session.listQuestions()).toEqual([]);
    await h.idle();
    await sent;
    expect(h.pty.writes).toEqual(delivery);
  } finally {
    finish.resolve();
    await permission;
  }
});

test("C-QUESTION-06 an interrupted question cannot release a held message into a second dialog", async () => {
  const h = await questionSession(singleQuestionToolInput, undefined, "owner");
  await h.hook("PermissionRequest");
  expect(await h.session.listQuestions()).toMatchObject([expectedSingleQuestionRequest]);
  const sent = h.session.sendMessage(heldMessage);
  void sent.catch(() => undefined);
  h.pty.emitData(
    "\x1b[2J\x1b[HDo you want to run this tool?\r\n❯ 1. Yes\r\n  2. No\r\nEsc to cancel",
  );
  await h.session.terminal.settled();
  await h.hook("PostToolUseFailure", { is_interrupt: true, error: "Interrupted" });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("blocked");
  expect(h.pty.writes).toEqual([]);
  h.pty.emitData(idleFrame);
  await h.session.terminal.settled();
  await sent;
  expect(h.pty.writes).toEqual(delivery);
});

test("C-QUESTION-06 SessionEnd withdraws an unpainted question and shutdown rejects its held message", async () => {
  const h = await questionSession(singleQuestionToolInput, undefined, "owner");
  await h.hook("PermissionRequest");
  expect(h.session.status).toBe("blocked");
  expect(await h.session.listQuestions()).toMatchObject([expectedSingleQuestionRequest]);
  const rejected = expect(h.session.sendMessage(heldMessage)).rejects.toMatchObject({
    code: "session_not_running",
  });
  await h.hook("SessionEnd", { reason: "prompt_input_exit" });
  expect(await h.session.listQuestions()).toEqual([]);
  await h.session.kill();
  await rejected;
  expect(h.pty.writes.join("")).not.toContain(heldMessage);
});

async function observeCallerDecision(h: Awaited<ReturnType<typeof pendingPreToolSession>>) {
  const events: ElwoodQuestionEvent[] = [];
  h.session.on("question", (event) => events.push(event));
  const pending = h.hook("PreToolUse", { tool_use_id: "owner", prompt_id: "turn" });
  try {
    await h.entered;
    const before = { status: h.session.status, requests: await h.session.listQuestions() };
    h.finish();
    await pending;
    const after = { status: h.session.status, requests: await h.session.listQuestions() };
    return { before, after, events };
  } finally {
    h.finish();
    await pending;
  }
}

const expectedDecision = {
  before: { status: "blocked", requests: [] },
  after: { status: "running", requests: [] },
  events: [],
};

test("C-QUESTION-06 a pending direct answer temporarily blocks a ready session without raising a question", async () => {
  const h = await pendingPreToolSession(directAnswer);
  expect(await observeCallerDecision(h)).toEqual(expectedDecision);
});

test("C-QUESTION-06 a pending denial temporarily blocks a ready session without raising a question", async () => {
  const h = await pendingPreToolSession({ permissionDecision: "deny" });
  expect(await observeCallerDecision(h)).toEqual(expectedDecision);
});

test("C-QUESTION-06 a pending direct answer temporarily blocks a running session without raising a question", async () => {
  const h = await pendingPreToolSession(directAnswer);
  await h.session.sendMessage("start the question turn");
  expect(h.session.status).toBe("running");
  expect(await observeCallerDecision(h)).toEqual(expectedDecision);
});

test("C-QUESTION-06 a pending denial temporarily blocks a running session without raising a question", async () => {
  const h = await pendingPreToolSession({ permissionDecision: "deny" });
  await h.session.sendMessage("start the question turn");
  expect(h.session.status).toBe("running");
  expect(await observeCallerDecision(h)).toEqual(expectedDecision);
});
