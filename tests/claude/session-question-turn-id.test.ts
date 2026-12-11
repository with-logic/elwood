/** Claude Stop and StopFailure can retire only the question owned by that main submission. */
import { afterEach, describe, expect, test } from "vitest";
import type { ClaudeSessionApi } from "../../src/index.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { questionTurnSession } from "./question-turn-helpers.ts";

afterEach(disposeQuestionSessions);

test.each([
  "Stop",
  "StopFailure",
] as const)("C-QUESTION-03 %s uses the raw submit ID when the question omits it", async (ending) => {
  const h = await questionTurnSession();
  await h.session.sendKeys("Ask me\r");
  await h.hook("UserPromptSubmit", { prompt_id: "current", prompt: "Ask me" });
  const original = await h.ask("own");
  await h.end(ending, "previous");
  expect(await h.session.listQuestions()).toEqual([original]);
  await h.end(ending, "current");
  expect(await h.session.listQuestions()).toEqual([]);
});

test.each([
  "Stop",
  "StopFailure",
] as const)("C-QUESTION-03 an anonymous %s from a questionless turn leaves its successor held", async (ending) => {
  const h = await questionTurnSession();
  await h.hook("UserPromptSubmit", { prompt_id: "prior", prompt: "first" });
  await h.hook("UserPromptSubmit", { prompt_id: "next", prompt: "second" });
  const successor = await h.ask("later");
  await h.end(ending);
  expect(await h.session.listQuestions()).toEqual([successor]);
  await h.end(ending, "next");
  expect(await h.session.listQuestions()).toEqual([]);
});

const submissions = [
  {
    name: "sendMessage",
    submit: (session: ClaudeSessionApi) => session.sendMessage("second"),
    writes: ["\x1b[200~second\x1b[201~", "\r"],
  },
  {
    name: "sendKeys",
    submit: (session: ClaudeSessionApi) => session.sendKeys("second\r"),
    writes: ["second\r"],
  },
  {
    name: "caller terminal",
    submit: (session: ClaudeSessionApi) => session.terminal.sendInput("second\r"),
    writes: ["second\r"],
  },
];

describe.each(submissions)("after a $name submission", ({ submit, writes }) => {
  test.each([
    "Stop",
    "StopFailure",
  ] as const)("C-QUESTION-03 a delayed %s with a reused prompt ID leaves the successor and its queued message held", async (ending) => {
    const h = await questionTurnSession();
    await h.idle();
    await h.session.sendMessage("first");
    await h.hook("UserPromptSubmit", { prompt_id: "reused", prompt: "first" });
    await h.ask("earlier", "reused");
    await h.end("Stop", "reused");
    expect(await h.session.listQuestions()).toEqual([]);
    await h.idle();
    await submit(h.session);
    await h.hook("UserPromptSubmit", { prompt_id: "reused", prompt: "second" });
    const successor = await h.ask("later", "reused");
    const held = h.session.sendMessage("held");
    void held.catch(() => undefined);
    const submitted = ["\x1b[200~first\x1b[201~", "\r", ...writes];
    await h.end(ending, "reused");
    expect(await h.session.listQuestions()).toEqual([successor]);
    expect(h.session.status).toBe("blocked");
    expect(h.pty.writes).toEqual(submitted);
    await h.hook("PostToolUseFailure", {
      tool_use_id: "later",
      prompt_id: "reused",
      error: "rejected",
      is_interrupt: true,
    });
    expect(await h.session.listQuestions()).toEqual([]);
    await h.idle();
    await held;
    expect(h.pty.writes).toEqual([...submitted, "\x1b[200~held\x1b[201~", "\r"]);
  });
});

test("C-QUESTION-03 a subagent submit cannot make a main prompt ID look reused", async () => {
  const h = await questionTurnSession();
  await h.hook("UserPromptSubmit", { prompt_id: "parent", prompt: "First" });
  await h.ask("native", "parent");
  await h.hook("UserPromptSubmit", { agent_id: "child", prompt_id: "parent", prompt: "Child" });
  await h.end("Stop", "parent");
  expect(await h.session.listQuestions()).toEqual([]);
});
