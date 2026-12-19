/** Pending questions and dialogs hold Claude's interrupt retry (PRD §5.3, C-API-38). */
import { afterEach, expect, test, vi } from "vitest";
import { turnEndPaintLimitMs } from "../../src/claude/session/turn-end-hold.ts";
import { idleScreen } from "../fixtures/offer-frames.ts";
import { asScreen, claudePicker } from "../helpers/model-pickers.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { questionTurnSession } from "./question-turn-helpers.ts";

const escapes = (writes: readonly string[]) => writes.filter((key) => key === "\x1b");

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test.each([
  "pending question",
  "raw input",
  "successor",
  "reused ID",
  "verified original echo",
  "unrendered dialog",
  "model picker",
  "pending render",
  "unblocked turn",
])("C-API-38 Claude checks input at the retry deadline (%s)", async (scenario) => {
  const h = await questionTurnSession();
  await h.idle();
  await h.session.sendMessage("first");
  expect(h.session.status).toBe("running");
  if (scenario === "successor" || scenario === "reused ID")
    await h.hook("UserPromptSubmit", { prompt_id: "turn", prompt: "first" });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const settled = vi.fn();
  const interrupted = h.session.interrupt({ timeoutMs: 400 }).finally(settled);
  const timeout = expect(interrupted).rejects.toMatchObject({ code: "interrupt_failed" });
  await vi.advanceTimersByTimeAsync(240);
  if (scenario === "model picker") h.pty.emitData(asScreen(claudePicker));
  if (scenario === "unrendered dialog")
    h.pty.emitData("\x1b[?2026hDo you want to create a file?\r\n❯ 1. Yes\r\n  2. No");
  await vi.advanceTimersByTimeAsync(9);
  await h.session.terminal.settled();
  if (scenario === "unrendered dialog")
    expect(h.session.terminal.xterm.modes.synchronizedOutputMode).toBe(true);
  expect(escapes(h.pty.writes)).toHaveLength(1);
  if (scenario === "pending question") {
    await h.hook("PreToolUse", { tool_use_id: "ask", prompt_id: "turn" });
    expect(await h.session.listQuestions()).toEqual([]);
  }
  if (scenario === "raw input") await h.session.sendKeys("my draft");
  if (scenario === "successor")
    await h.hook("UserPromptSubmit", { prompt_id: "second", prompt: "next" });
  if (scenario === "reused ID")
    await h.hook("UserPromptSubmit", { prompt_id: "turn", prompt: "next" });
  if (scenario === "verified original echo")
    await h.hook("UserPromptSubmit", { prompt_id: "turn", prompt: "first" });
  if (scenario === "pending render") h.pty.emitData(asScreen(claudePicker));
  await vi.advanceTimersByTimeAsync(1);
  expect(h.session.status).toBe("running");
  const atDeadline = escapes(h.pty.writes);
  await vi.advanceTimersByTimeAsync(149);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await timeout;
  const retry = scenario === "unblocked turn" || scenario === "verified original echo";
  expect(atDeadline).toHaveLength(retry ? 2 : 1);
  expect(escapes(h.pty.writes)).toEqual(atDeadline);
});

async function pickerTurn() {
  const h = await questionTurnSession();
  await h.idle();
  await h.session.sendMessage("first");
  await h.hook("UserPromptSubmit", { prompt_id: "turn", prompt: "first" });
  await h.idle();
  return h;
}

test.each([
  "human",
  "session",
])("C-API-38 C-API-55 a picker opened by the %s keeps input during a blank repaint", async (owner) => {
  const h = await pickerTurn();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const ready = vi.fn();
  const interrupted = h.session.interrupt({ timeoutMs: 400 }).then(ready);
  const picking =
    owner === "session"
      ? expect(h.session.setModel("haiku")).rejects.toMatchObject({ code: "session_not_running" })
      : undefined;
  await vi.advanceTimersByTimeAsync(180);
  if (picking) expect(h.pty.writes.join("")).toContain("/model\r");
  h.pty.emitData(asScreen(claudePicker));
  await vi.advanceTimersByTimeAsync(20);
  await h.session.terminal.settled();
  h.pty.emitData("\x1b[H\x1b[2J");
  await vi.advanceTimersByTimeAsync(49);
  await h.session.terminal.settled();
  await vi.advanceTimersByTimeAsync(1);
  expect(h.session.status).toBe("running");
  const atRetry = escapes(h.pty.writes);
  expect(ready).not.toHaveBeenCalled();
  await h.end("Stop", "turn");
  expect(ready).toHaveBeenCalledOnce();
  await interrupted;
  expect(h.session.status).toBe("ready");
  vi.useRealTimers();
  await h.session.stop();
  await picking;
  expect(atRetry).toHaveLength(1);
});

test("C-ATTN-10 C-API-38 retry without queued input does not issue a hold expiry warning", async () => {
  const answers = { "Which test note?": "Brief (short)" };
  const h = await questionTurnSession({
    PermissionRequest: {
      AskUserQuestion: () => ({ behavior: "allow", updatedInput: { answers } }),
    },
  });
  await h.idle();
  await h.session.sendMessage("first");
  await h.hook("UserPromptSubmit", { prompt_id: "turn", prompt: "first" });
  const owner = { prompt_id: "turn", tool_use_id: "ask" };
  await h.hook("PermissionRequest", owner);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const warnings: string[] = [];
  h.session.on("warning", (event) => {
    warnings.push(event.code);
  });
  await h.hook("PostToolUse", { ...owner, tool_response: { answers } });
  expect(await h.session.listQuestions()).toEqual([]);
  h.pty.emitData(idleScreen);
  const idle = h.session.terminal.settled();
  await vi.advanceTimersByTimeAsync(1_000);
  await idle;
  expect(h.session.status).toBe("running");
  // The other Stop arms the auto-mode hold. Our direct answer still owns input.
  await h.end("Stop", "another-turn");
  expect(h.session.status).toBe("running");

  const attempt = async () => {
    const interrupted = expect(h.session.interrupt({ timeoutMs: 350 })).rejects.toMatchObject({
      code: "interrupt_failed",
    });
    await vi.advanceTimersByTimeAsync(350);
    await interrupted;
    expect(h.session.status).toBe("running");
  };
  await attempt();
  await vi.advanceTimersByTimeAsync(turnEndPaintLimitMs);
  await attempt();
  await vi.advanceTimersByTimeAsync(200);
  await h.end("Stop", "turn");
  expect(warnings).toEqual([]);
  expect(escapes(h.pty.writes)).toHaveLength(2);
});

test("C-API-38 a picker reserves input between writing /model and its Enter", async () => {
  const h = await pickerTurn();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const interrupted = h.session.interrupt();
  await vi.advanceTimersByTimeAsync(240);
  const picking = expect(h.session.setModel("haiku")).rejects.toMatchObject({
    code: "session_not_running",
  });
  await vi.advanceTimersByTimeAsync(9);
  const stage = h.pty.writes.at(-1);
  await vi.advanceTimersByTimeAsync(1);
  const atRetry = escapes(h.pty.writes);
  await h.end("Stop", "turn");
  await interrupted;
  vi.useRealTimers();
  await h.session.stop();
  await picking;
  expect(stage).toBe("/model");
  expect(atRetry).toHaveLength(1);
});

test.each([4, 5])("C-API-38 C-API-55 retry after %i picker clearance readings", async (count) => {
  const h = await pickerTurn();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const interrupted = h.session.interrupt();
  h.pty.emitData(asScreen(claudePicker));
  await vi.advanceTimersByTimeAsync(10);
  await h.session.terminal.settled();
  // Space clear frames past the 40 ms minimum. Only the fifth releases the hold.
  for (let index = 0; index < count; index++) {
    const rendered = h.idle();
    await vi.advanceTimersByTimeAsync(45);
    await rendered;
  }
  await vi.advanceTimersByTimeAsync(240 - 45 * count);
  expect(h.session.status).toBe("running");
  await h.end("Stop", "turn");
  await interrupted;
  expect(escapes(h.pty.writes)).toHaveLength(count === 4 ? 1 : 2);
});
