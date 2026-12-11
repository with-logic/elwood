/** Native render and input ownership at the missing question deadline (PRD §5.10). */

import { afterEach, expect, test, vi } from "vitest";
import { ClaudeQuestionIdleRecovery } from "../../src/claude/questions/idle-recovery.ts";
import type { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import { ptyOutputPending } from "../../src/terminal/cursor.ts";
import { delivery, recoverySession } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test("C-QUESTION-03 a working frame received just before expiry holds input even before it renders", async () => {
  const h = await recoverySession();
  await h.hook("PermissionRequest");
  const sent = h.queue();
  h.startClock();
  await h.paint();
  await vi.advanceTimersByTimeAsync(29_899);

  const { xterm } = h.session.terminal;
  const write = xterm.write.bind(xterm);
  let draw = () => {};
  vi.spyOn(xterm, "write").mockImplementationOnce((data, done) => {
    draw = () => write(data, done);
  });
  h.pty.emitData("\x1b[2J\x1b[HWorking");
  try {
    await vi.advanceTimersByTimeAsync(1_000);
    expect(ptyOutputPending(h.session.terminal)).toBe(true);
    expect(h.warnings).toEqual([]);
    expect(h.pty.writes).toEqual([]);
  } finally {
    draw();
    await vi.advanceTimersByTimeAsync(100);
    await h.session.terminal.settled();
  }
  expect(h.session.terminal.snapshot().text).toContain("Working");
  await h.paint();
  await vi.advanceTimersByTimeAsync(29_899);
  expect(h.warnings).toEqual([]);
  expect(h.pty.writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.warnings.map(({ code }) => code)).toEqual(["question_end_unconfirmed"]);
  expect(h.pty.writes).toEqual(delivery);
  await sent;
});

test("C-QUESTION-03 a competing blocking prompt at expiry keeps the queued message and its status", async () => {
  const h = await recoverySession();
  await h.hook("PermissionRequest");
  const sent = h.queue();
  h.startClock();
  await h.paint();
  const session = h.session as ClaudeSessionImpl;
  // Deliver the same status evidence as the attention observer, synchronously during expiry.
  h.session.on("warning", ({ code }) => {
    if (code === "question_end_unconfirmed") session.submitEvidence("blocking_prompt_shown");
  });
  const before = session.statusDecisions().length;
  await vi.advanceTimersByTimeAsync(31_000);
  expect(h.warnings.map(({ code }) => code)).toEqual(["question_end_unconfirmed"]);
  expect(
    session
      .statusDecisions()
      .slice(before)
      .map(({ evidence }) => evidence),
  ).toEqual(["blocking_prompt_shown"]);
  expect(session.status).toBe("blocked");
  expect(h.pty.writes).toEqual([]);
  session.submitEvidence("blocking_prompt_cleared");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.pty.writes).toEqual(delivery);
  await sent;
});

test("C-QUESTION-03 a deadline whose candidate already closed cannot declare a turn end", async () => {
  const h = await recoverySession();
  const release = vi.fn();
  const candidateAlreadyClosed = vi.fn(() => false);
  const recovery = new ClaudeQuestionIdleRecovery(
    h.session.terminal,
    () => true,
    candidateAlreadyClosed,
    release,
  );
  h.startClock();
  await h.paint();
  recovery.refresh(true);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(candidateAlreadyClosed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(candidateAlreadyClosed).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
  expect(recovery.holdsInput).toBe(false);
});
