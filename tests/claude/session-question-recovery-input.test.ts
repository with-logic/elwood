/** Only a fresh native idle frame can restart Claude question recovery after caller input (PRD §5.10). */

import { afterEach, expect, test, vi } from "vitest";
import type { ClaudeSessionApi } from "../../src/index.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { composer } from "../unit/questions/lifecycle-helpers.ts";
import { delivery, idleFrame, recoverySession } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

const raw = "new native turn\r";
test.each([
  ["sendKeys", (s: ClaudeSessionApi) => s.sendKeys(raw)],
  ["terminal.sendInput", (s: ClaudeSessionApi) => s.terminal.sendInput(Buffer.from(raw))],
  ["xterm.input", (s: ClaudeSessionApi) => s.terminal.xterm.input(raw)],
] as const)("C-QUESTION-03 %s invalidates the idle deadline before the physical write", async (_, write) => {
  const h = await recoverySession();
  await h.hook("PermissionRequest");
  const sent = h.queue();
  h.startClock();
  await h.paint();
  await vi.advanceTimersByTimeAsync(29_800);
  const forward = h.pty.write.bind(h.pty);
  vi.spyOn(h.pty, "write").mockImplementationOnce((input) => {
    vi.advanceTimersByTime(200);
    forward(input);
  });
  await write(h.session);
  await h.hook("StopFailure", { prompt_id: "other", error: "rate_limit" });
  await vi.advanceTimersByTimeAsync(31_000);
  expect(h.warnings).toEqual([]);
  expect(h.pty.writes).toEqual([raw]);

  await h.paint();
  await vi.advanceTimersByTimeAsync(29_899);
  expect(h.pty.writes).toEqual([raw]);
  expect(h.warnings).toEqual([]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(h.warnings.map(({ code }) => code)).toEqual(["question_end_unconfirmed"]);
  expect(h.pty.writes).toEqual([raw, ...delivery]);
  await sent;
});

test("C-QUESTION-03 main prompt invalidates idle until Claude repaints, and a subagent prompt leaves its deadline intact", async () => {
  const h = await recoverySession();
  await h.hook("PermissionRequest", { prompt_id: "prior" });
  const sent = h.queue();
  h.startClock();
  await h.paint();
  await vi.advanceTimersByTimeAsync(29_000);
  await h.hook("UserPromptSubmit", { prompt_id: "next", prompt: "new turn" });
  const hostPaint = h.session.terminal.writeOutput(idleFrame);
  await vi.advanceTimersByTimeAsync(100);
  await hostPaint;
  await h.session.resize({ cols: 130, rows: 40 });
  await h.session.listQuestions();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.warnings).toEqual([]);
  expect(h.pty.writes).toEqual([]);

  await h.paint();
  await vi.advanceTimersByTimeAsync(29_899);
  await h.hook("UserPromptSubmit", { agent_id: "child", prompt: "subagent turn" });
  expect(h.warnings).toEqual([]);
  expect(h.pty.writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(h.warnings.map(({ code }) => code)).toEqual(["question_end_unconfirmed"]);
  expect(h.pty.writes).toEqual(delivery);
  await sent;
});

test.each([
  "esc to interrupt",
  "Do you want to run this?\n1. Yes\nEsc to cancel",
])("C-QUESTION-03 native working or blocking chrome beside the empty composer prevents expiry (%s)", async (chrome) => {
  const h = await recoverySession();
  await h.hook("PermissionRequest");
  const sent = h.queue();
  h.startClock();
  await h.paint(`\x1b[2J\x1b[H${claudeTty(`${composer().text}\n${chrome}`)}`);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.warnings).toEqual([]);
  expect(h.pty.writes).toEqual([]);
  await h.paint();
  await vi.advanceTimersByTimeAsync(30_100);
  expect(h.warnings.map(({ code }) => code)).toEqual(["question_end_unconfirmed"]);
  expect(h.pty.writes).toEqual(delivery);
  await sent;
});
