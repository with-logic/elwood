/** A native ending can arrive on either side of the first verified idle composer (PRD §5.10). */
import { afterEach, expect, test, vi } from "vitest";
import { turnEndSettleMs } from "../../src/claude/session/turn-end-hold.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { advanceUntil } from "../helpers/advance-until.ts";
import { delivery, idleFrame, recoverySession } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

const turn = { prompt_id: "turn" };
const interrupted = { ...turn, is_interrupt: true, error: "Interrupted" };

test("C-QUESTION-06 dismissal before idle paint waits for the composer to deliver held input", async () => {
  const h = await recoverySession();
  await h.hook("PermissionRequest", turn);
  expect(h.session.status).toBe("blocked");
  const sent = h.queue();
  h.startClock();
  await h.hook("PostToolUseFailure", interrupted);
  expect(await h.session.listQuestions()).toEqual([]);
  await h.paint("\x1b[2J\x1b[H  ⎿  Interrupted · What should Claude do instead?");
  expect(h.session.status).toBe("running");
  expect(h.pty.writes).toEqual([]);

  await h.paint();
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "rendered_turn_ended",
      from: "running",
      to: "ready",
      reason: expect.stringContaining("Idle composer after question dismissal"),
    }),
  );
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(h.pty.writes).toEqual(delivery);
});

test("C-QUESTION-06 StopFailure ends the owning turn after a hook denial already withdrew its question", async () => {
  const h = await recoverySession({
    PreToolUse: { AskUserQuestion: () => ({ permissionDecision: "deny" }) },
  });
  await h.hook("PermissionRequest", turn);
  expect(await h.session.listQuestions()).toHaveLength(1);
  const sent = h.queue();
  await h.hook("PreToolUse", turn);
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("running");
  expect(h.pty.writes).toEqual([]);

  await h.hook("StopFailure", { ...turn, error: "rate_limit" });
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "rendered_turn_ended",
      from: "running",
      to: "ready",
      reason: expect.stringContaining("AskUserQuestion released"),
    }),
  );
  h.startClock();
  await h.paint();
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(h.pty.writes).toEqual(delivery);
});

test("C-QUESTION-06 auto-mode dismissal restores readiness and holds the queued paste through the offer window", async () => {
  const h = await recoverySession();
  await h.hook("PermissionRequest", turn);
  const sent = h.queue();
  h.startClock();
  await h.paint(idleFrame.replace("⏸ manual mode on", "⏵⏵ auto mode on"));
  expect(h.session.status).toBe("blocked");
  await h.hook("PostToolUseFailure", interrupted);
  expect(await h.session.listQuestions()).toEqual([]);
  // The accepted queued submission may already have changed ready to running before its paste.
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "blocking_prompt_cleared", from: "blocked", to: "ready" }),
  );
  await vi.advanceTimersByTimeAsync(turnEndSettleMs / 2);
  expect(h.pty.writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(turnEndSettleMs + 1_000);
  await sent;
  expect(h.pty.writes).toEqual(delivery);
});

test("C-QUESTION-06 clearing another prompt over a staged paste cannot release Enter after question dismissal", async () => {
  const h = await recoverySession();
  const prompt = "Check: line one.\nLine two.\nLine three.\nReply with exactly OK.";
  const paste = `\x1b[200~${prompt}\x1b[201~`;
  h.startClock();
  await h.paint();
  const sending = h.session.sendMessage(prompt);
  void sending.catch(() => undefined);
  await advanceUntil(() => h.pty.writes.includes(paste));
  await h.paint(permissionScreen);
  await h.hook("PermissionRequest", turn);
  await h.hook("PostToolUseFailure", interrupted);
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("blocked");

  // Claude 2.1.332 retained the staged draft when its offer closed. That clears
  // ordinary prompt attention, but cannot prove the dismissed question has returned to idle.
  const staged = readNativeInputFrame(
    new URL("../fixtures/claude-2.1.332/offer-closed-staged.json", import.meta.url),
  );
  await h.paint(nativeFrameOutput(staged));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.session.status).toBe("blocked");
  expect(h.pty.writes).toEqual([paste]);

  await h.paint();
  await vi.advanceTimersByTimeAsync(1_000);
  await sending;
  expect(h.pty.writes).toEqual([paste, "\r"]);
});

test("C-QUESTION-06 an unpainted question dismissed between paste and Enter holds that Enter until idle", async () => {
  const h = await recoverySession();
  h.startClock();
  await h.paint();
  const sending = h.queue();
  await advanceUntil(() => h.pty.writes.length === 1);
  await h.hook("PermissionRequest", turn);
  await h.hook("PostToolUseFailure", interrupted);
  expect(h.session.status).toBe("running");
  expect(await h.session.listQuestions()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.pty.writes).toEqual(delivery.slice(0, 1));

  await h.paint();
  await vi.advanceTimersByTimeAsync(1_000);
  await sending;
  expect(h.pty.writes).toEqual(delivery);
});
