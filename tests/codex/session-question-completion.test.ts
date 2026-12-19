/** An unconfirmed native answer and a verified root completion (C-CODEX-31, C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { AttentionWatcher } from "../../src/core/attention.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { fixture, records } from "../unit/codex-questions/helpers.ts";
import { ptys } from "./helpers.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

async function unconfirmedQuestion() {
  const h = await launch({ cols: 140, rows: 45 });
  const turn = boundaries("plain-turn");
  const idle = codexTty(codexComposer);
  await h.attach();
  await h.paint(idle);
  h.append(turn.start, ...records("async-records.json").slice(0, 3));
  await h.poll();
  const panel = fixture("async-editor-first.txt");
  const badge = fixture("async-badge.txt");
  await h.paint(tty(badge.slice(badge.lastIndexOf("• Queued follow-up inputs")).trimEnd()));
  await h.paint(tty(panel.slice(panel.lastIndexOf("• Queued follow-up inputs")).trimEnd()));
  const requests = await h.session.listQuestions();
  const request = requests[0]!;
  const question = request.questions[0]!;
  const answer = h.session.answerQuestions(
    request.id,
    [{ questionId: question.id, optionIds: [question.options[0]!.id] }],
    { timeoutMs: 100 },
  );
  const outcome = answer.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(200);
  const answerOutcome = await outcome;

  const queued = h.session.sendMessage("after the question");
  void queued.catch(() => {});
  const complete = async () => {
    h.append(
      { type: "event_msg", payload: { type: "agent_message", message: "Finished." } },
      turn.end,
    );
    await h.poll();
  };
  const restoreComposer = async () => {
    // The incident did not capture the missing clearance edge. Drop just that
    // notification, leaving the frame, native question and write guards intact.
    const observe = AttentionWatcher.prototype.observe;
    const missingClear = vi
      .spyOn(AttentionWatcher.prototype, "observe")
      .mockImplementation(function (this: AttentionWatcher, reading) {
        const edge = observe.call(this, reading);
        return edge?.edge === "cleared" ? undefined : edge;
      });
    await h.paint(idle);
    missingClear.mockRestore();
  };
  return {
    session: h.session,
    endingDecisions: () =>
      h.session.statusDecisions().filter(({ evidence }) => evidence === "rollout_turn_ended"),
    poll: h.poll,
    complete,
    restoreComposer,
    queued,
    answerOutcome,
    request,
  };
}

test("C-API-33 C-CODEX-31 a question panel causes one ignored completion decision before release", async () => {
  const h = await unconfirmedQuestion();
  expect(h.answerOutcome).toMatchObject({ code: "question_answer_failed" });
  expect(await h.session.listQuestions()).not.toContainEqual(h.request);
  expect(h.session.status).toBe("blocked");
  expect(ptys[0]!.writes).toEqual(["\r"]);
  await h.complete();
  await h.poll();
  expect(h.endingDecisions()).toStrictEqual([
    {
      evidence: "rollout_turn_ended",
      from: "blocked",
      to: undefined,
      reason: "ignored: input is still blocked",
    },
  ]);
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("blocked");
  expect(ptys[0]!.writes).toEqual(["\r"]);
  await h.restoreComposer();
  await vi.advanceTimersByTimeAsync(800);
  expect(h.endingDecisions()).toHaveLength(2);
  expect(h.endingDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "rollout_turn_ended",
      from: "blocked",
      to: "ready",
    }),
  );
  expect(await h.session.listQuestions()).toEqual([]);
  await h.queued;
  expect(ptys[0]!.writes).toEqual(["\r", "\x1b[200~after the question\x1b[201~", "\r"]);
});

test("C-API-33 C-CODEX-31 an idle composer allows completion without an input hold", async () => {
  const h = await unconfirmedQuestion();
  expect(h.answerOutcome).toMatchObject({ code: "question_answer_failed" });
  expect(await h.session.listQuestions()).not.toContainEqual(h.request);
  expect(h.session.status).toBe("blocked");
  expect(ptys[0]!.writes).toEqual(["\r"]);
  await h.restoreComposer();
  await h.poll();
  expect(h.session.status).toBe("blocked");
  expect(ptys[0]!.writes).toEqual(["\r"]);
  await h.complete();
  await vi.advanceTimersByTimeAsync(800);
  expect(h.endingDecisions()).toEqual([
    expect.objectContaining({
      evidence: "rollout_turn_ended",
      from: "blocked",
      to: "ready",
    }),
  ]);
  expect(await h.session.listQuestions()).toEqual([]);
  await h.queued;
  expect(ptys[0]!.writes).toEqual(["\r", "\x1b[200~after the question\x1b[201~", "\r"]);
});
