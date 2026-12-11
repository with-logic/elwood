/** A new main turn invalidates the previous question recovery deadline (C-QUESTION-03). */
import { afterEach, expect, test, vi } from "vitest";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { composer, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test.each([
  "before",
  "after",
] as const)("C-QUESTION-03 a main submit requires a full fresh idle interval when Claude repaints %s the old deadline", async (repaintTiming) => {
  const h = await questionSession(singleQuestionToolInput, undefined, "native");
  const warnings: string[] = [];
  h.session.on("warning", (event) => {
    if (event.code === "question_end_unconfirmed") warnings.push(event.code);
  });
  await h.hook("PermissionRequest", { prompt_id: "prior" });
  const requests = await h.session.listQuestions();
  expect(requests).toHaveLength(1);
  const send = h.session.sendMessage("held after submit");
  void send.catch(() => undefined);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const idleFrame = `\x1b[2J\x1b[H${claudeTty(composer().text)}`;
  const repaint = async () => {
    h.pty.emitData(idleFrame);
    await vi.advanceTimersByTimeAsync(100);
    await h.session.terminal.settled();
  };
  await repaint();
  await vi.advanceTimersByTimeAsync(29_000);
  await h.hook("UserPromptSubmit", { prompt_id: "next", prompt: "new turn" });
  if (repaintTiming === "after") {
    // A host render and a late hook outcome both revisit the composer before Claude repaints.
    const hostFrame = h.session.terminal.writeOutput(idleFrame);
    await vi.advanceTimersByTimeAsync(100);
    await hostFrame;
    await h.hook("StopFailure", { prompt_id: "other", error: "rate_limit" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await h.session.listQuestions()).toEqual(requests);
    expect(warnings).toEqual([]);
    expect(h.pty.writes).toEqual([]);
  }

  await repaint();
  await vi.advanceTimersByTimeAsync(29_899);
  await h.hook("UserPromptSubmit", { agent_id: "child", prompt: "subagent turn" });
  expect(await h.session.listQuestions()).toEqual(requests);
  expect(h.pty.writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await h.session.listQuestions()).toEqual([]);
  expect(warnings).toEqual(["question_end_unconfirmed"]);
  await send;
  expect(h.pty.writes).toEqual(["\x1b[200~held after submit\x1b[201~", "\r"]);
});

test("C-QUESTION-03 expiry reports its close but rechecks idle after a question observer changes the frame", async () => {
  const h = await questionSession(singleQuestionToolInput, undefined, "native");
  await h.hook("PermissionRequest");
  const warnings: string[] = [];
  h.session.on("warning", (event) => warnings.push(event.code));
  h.session.on("question", ({ phase }) => {
    if (phase === "closed") h.pty.emitData("\x1b[2J\x1b[HClaude is working");
  });
  const send = h.session.sendMessage("held across close observer");
  void send.catch(() => undefined);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const idleFrame = `\x1b[2J\x1b[H${claudeTty(composer().text)}`;
  h.pty.emitData(idleFrame);
  await vi.advanceTimersByTimeAsync(30_100);
  expect(warnings).toEqual(["question_end_unconfirmed"]);
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("running");
  expect(h.pty.writes).toEqual([]);
  h.pty.emitData(idleFrame);
  await vi.advanceTimersByTimeAsync(1000);
  await send;
  expect(h.pty.writes).toEqual(["\x1b[200~held across close observer\x1b[201~", "\r"]);
});
