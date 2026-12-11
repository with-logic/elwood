/** Recover a Claude AskUserQuestion with no ending only after verified native idle (PRD §5.10). */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import type { ElwoodActivityEvent, ElwoodWarningEvent } from "../../src/index.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { delivery, heldMessage, recoverySession } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test("C-QUESTION-03 a missing ending warns once after 30 seconds of verified idle and delivers held input", async () => {
  const h = await recoverySession();
  await h.hook("PermissionRequest");
  const sent = h.queue();
  h.startClock();
  await h.paint();
  await vi.advanceTimersByTimeAsync(29_000);
  await h.paint("\x1b[2J\x1b[HWorking");
  await vi.advanceTimersByTimeAsync(60_000);
  await h.paint();
  await vi.advanceTimersByTimeAsync(29_899);
  expect(h.warnings).toEqual([]);
  expect(h.pty.writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(1000);
  const warning = {
    elwoodSessionId: h.session.elwoodSessionId,
    agent: "claude",
    source: "terminal",
    severity: "warning",
    code: "question_end_unconfirmed",
    raw: "question_end_unconfirmed",
    message:
      "Claude returned to its idle composer for 30 seconds without confirming the question's end. Elwood released the question.",
  } satisfies ElwoodWarningEvent;
  expect(h.warnings).toStrictEqual([warning]);
  expect(h.activities).toStrictEqual([
    {
      elwoodSessionId: h.session.elwoodSessionId,
      agent: "claude",
      source: "terminal",
      kind: "warning",
      label: warning.code,
      text: warning.message,
      raw: warning,
    } satisfies ElwoodActivityEvent,
  ]);
  expect(h.pty.writes).toEqual(delivery);
  await sent;
  await h.paint();
  await vi.advanceTimersByTimeAsync(31_000);
  expect(h.warnings).toHaveLength(1);
  expect(h.pty.writes).toEqual(delivery);
});

test("C-QUESTION-03 an unresolved caller hook keeps the held message even on a native idle composer", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<undefined>();
  const h = await recoverySession({
    PermissionRequest: {
      AskUserQuestion: () => {
        entered.resolve();
        return release.promise;
      },
    },
  });
  const hook = h.hook("PermissionRequest");
  await entered.promise;
  const sent = h.queue();
  h.startClock();
  try {
    await h.paint();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.warnings).toEqual([]);
    expect(h.pty.writes).toEqual([]);
  } finally {
    release.resolve(undefined);
    await hook;
  }
  await h.paint();
  await vi.advanceTimersByTimeAsync(30_100);
  expect(h.warnings.map(({ code }) => code)).toEqual(["question_end_unconfirmed"]);
  expect(h.pty.writes).toEqual(delivery);
  await sent;
});

test("C-QUESTION-03 shutdown cancels an armed deadline and rejects the held message", async () => {
  const h = await recoverySession();
  await h.hook("PermissionRequest");
  const rejection = expect(h.queue()).rejects.toMatchObject({ code: "session_not_running" });
  h.startClock();
  await h.paint();
  await vi.advanceTimersByTimeAsync(29_000);
  await h.session.kill();
  await rejection;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.warnings).toEqual([]);
  expect(h.pty.writes.join("")).not.toContain(heldMessage);
});

test("C-QUESTION-03 a visible picker stays held and its disappearance still closes immediately", async () => {
  const h = await recoverySession();
  await h.hook("PermissionRequest");
  await h.show(fixture("freeform-questions"));
  const requests = await h.session.listQuestions();
  expect(requests).toHaveLength(1);
  const sent = h.queue();
  h.startClock();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await h.session.listQuestions()).toEqual(requests);
  expect(h.pty.writes).toEqual([]);
  await h.paint();
  expect(await h.session.listQuestions()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(h.pty.writes).toEqual(delivery);
  await sent;
  expect(h.warnings).toEqual([]);
});

test.each([
  false,
  true,
])("C-QUESTION-03 answer expiry releases input (listener repaints %s)", async (repaint) => {
  const h = await recoverySession();
  await h.hook("PermissionRequest");
  h.startClock();
  const picker = h.show(fixture("freeform-questions"));
  await vi.advanceTimersByTimeAsync(100);
  await picker;
  const [request] = await h.session.listQuestions();
  const question = request?.questions[0];
  const option = question?.options[0];
  if (!(request && question && option)) throw new Error("missing public question");
  const answer = h.session.answerQuestions(
    request.id,
    [{ questionId: question.id, optionIds: [option.id] }],
    { timeoutMs: 60_000 },
  );
  const rejected = expect(answer).rejects.toMatchObject({
    code: "question_answer_failed",
    details: { category: "adapter", state: "submitted" },
  });
  await vi.advanceTimersByTimeAsync(1_500);
  expect(h.pty.writes).toEqual(["\r"]);
  const answerWrites = [...h.pty.writes];
  const sent = h.queue();
  const reasons: string[] = [];
  h.session.on("question", (event) => {
    if (event.phase === "closed") {
      reasons.push(event.reason);
      if (repaint) h.pty.emitData("\x1b[2J\x1b[HWorking");
    }
  });
  await h.paint();
  expect(await h.session.listQuestions()).toEqual([request]);
  expect(h.session.status).toBe("ready");
  expect(h.pty.writes).toEqual(answerWrites);
  const beforeExpiry = h.session.statusDecisions().length;
  await vi.advanceTimersByTimeAsync(30_100);
  await rejected;
  expect(reasons).toEqual(["unavailable"]);
  expect(h.warnings.map(({ code }) => code)).toEqual(["question_end_unconfirmed"]);
  if (repaint) {
    expect(h.pty.writes).toEqual(answerWrites);
    await h.paint();
    await vi.advanceTimersByTimeAsync(1000);
  }
  const expiryDecisions = h.session.statusDecisions().slice(beforeExpiry);
  expect(expiryDecisions).toContainEqual(
    expect.objectContaining({ evidence: "caller_submitted", from: "ready", to: "running" }),
  );
  expect(h.pty.writes).toEqual([...answerWrites, ...delivery]);
  await sent;
});

test("C-QUESTION-03 verified idle expires the question while the render turn is still running", async () => {
  const h = await recoverySession();
  if (!(h.session instanceof ClaudeSessionImpl)) throw new Error("Expected live Claude session");
  await h.hook("PermissionRequest");
  h.startClock();
  await h.paint();
  // A running turn can still own the live session when the missing-ending deadline expires.
  h.session.submitEvidence("caller_submitted");
  expect(h.session.status).toBe("running");
  await vi.advanceTimersByTimeAsync(30_100);
  expect(h.session.statusDecisions().at(-1)).toMatchObject({
    evidence: "rendered_turn_ended",
    from: "running",
    to: "ready",
  });
});
