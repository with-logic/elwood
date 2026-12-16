/** An unconfirmed native answer and a verified root completion (C-CODEX-31, C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { AttentionWatcher } from "../../src/core/attention.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { fixture, records } from "../unit/codex-questions/helpers.ts";
import { ptys } from "./helpers.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

test.each([
  "before",
  "after",
] as const)("C-CODEX-31 a verified end %s composer clearance settles an unconfirmed question", async (order) => {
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
  expect(h.session.status).toBe("blocked");
  const requests = await h.session.listQuestions();
  expect(requests).toHaveLength(2);
  const request = requests[0]!;
  const question = request.questions[0]!;
  const answer = h.session.answerQuestions(
    request.id,
    [{ questionId: question.id, optionIds: [question.options[0]!.id] }],
    { timeoutMs: 100 },
  );
  const rejected = expect(answer).rejects.toMatchObject({ code: "question_answer_failed" });
  await vi.advanceTimersByTimeAsync(200);
  await rejected;
  expect(ptys[0]!.writes).toEqual(["\r"]);
  expect(await h.session.listQuestions()).not.toContainEqual(request);

  const queued = h.session.sendMessage("after the question");
  void queued.catch(() => {});
  const complete = async () => {
    h.append(
      { type: "event_msg", payload: { type: "agent_message", message: "Finished." } },
      turn.end,
    );
    await h.poll();
  };
  if (order === "before") {
    await complete();
    expect(await h.session.listQuestions()).toEqual([]);
    expect(h.session.status).toBe("blocked");
    expect(ptys[0]!.writes).toEqual(["\r"]);
  }

  // The incident did not capture the missing clearance edge. Drop just that
  // notification, leaving the frame, native question and write guards intact.
  const observe = AttentionWatcher.prototype.observe;
  const missingClear = vi.spyOn(AttentionWatcher.prototype, "observe").mockImplementation(function (
    this: AttentionWatcher,
    reading,
  ) {
    const edge = observe.call(this, reading);
    return edge?.edge === "cleared" ? undefined : edge;
  });
  await h.paint(idle);
  missingClear.mockRestore();
  if (order === "after") {
    await h.poll();
    expect(h.session.status).toBe("blocked");
    expect(ptys[0]!.writes).toEqual(["\r"]);
    await complete();
  }
  await vi.advanceTimersByTimeAsync(800);
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "rollout_turn_ended",
      from: "blocked",
      to: "ready",
    }),
  );
  expect(await h.session.listQuestions()).toEqual([]);
  await queued;
  expect(ptys[0]!.writes).toEqual(["\r", "\x1b[200~after the question\x1b[201~", "\r"]);
});
