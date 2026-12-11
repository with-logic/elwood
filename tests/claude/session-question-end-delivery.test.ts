/** Claude failure is delivered to every observer before an owned question can release input. */
import { afterEach, expect, test, vi } from "vitest";
import {
  type ClaudeHookBridgeFactory,
  currentClaudeHookBridgeFactory,
  setHookBridgeFactoryForTests,
} from "../../src/claude/session/bridge.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { nativeQuestions } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { questionTurnSession } from "./question-turn-helpers.ts";

afterEach(disposeQuestionSessions);

test("C-QUESTION-03 StopFailure reaches every observer before the question closes and ready drains input", async () => {
  const h = await questionTurnSession();
  await h.hook("PermissionRequest", { tool_use_id: "native", prompt_id: "own" });
  expect(h.session.status).toBe("blocked");
  expect(await h.session.listQuestions()).toHaveLength(1);
  const order: string[] = [];
  const warnings: string[] = [];
  h.session.on("warning", ({ code }) => warnings.push(code));
  h.session.on("activity", (event) => {
    if (event.kind === "turn_failure") {
      order.push(`first ${h.session.status}`);
      throw new Error("failure observer");
    }
  });
  h.session.on("activity", (event) => {
    if (event.kind === "turn_failure") order.push(`last ${h.session.status}`);
  });
  h.session.on("question", ({ phase }) => {
    if (phase === "closed") order.push("closed");
  });
  h.session.on("status", ({ status }) => {
    if (status === "ready") order.push("ready");
  });
  const write = h.pty.write.bind(h.pty);
  vi.spyOn(h.pty, "write").mockImplementation((data) => {
    order.push(String(data));
    write(data);
  });
  const send = h.session.sendMessage("after failure");
  void send.catch(() => undefined);
  await h.end("StopFailure", "own");
  expect(await h.session.listQuestions()).toEqual([]);
  await h.idle();
  await send;
  expect(order).toEqual([
    "first blocked",
    "last blocked",
    "closed",
    "ready",
    "\x1b[200~after failure\x1b[201~",
    "\r",
  ]);
  expect(warnings).toContain("hook_observer_failed");
});

test.each([
  "Stop",
  "StopFailure",
] as const)("C-QUESTION-03 a subagent %s sharing the parent's prompt leaves its question held", async (ending) => {
  const h = await questionTurnSession();
  const parent = await h.ask("native", "parent");
  await h.end(ending, "parent", { agent_id: "child" });
  expect(await h.session.listQuestions()).toEqual([parent]);
});

test("C-QUESTION-03 an unblocked Stop closes the question that a blocked Stop preserved", async () => {
  let block = true;
  const h = await questionTurnSession({
    Stop: () => (block ? { decision: "block", reason: "work remains" } : undefined),
  });
  const original = await h.ask("native", "own");
  await h.end("Stop", "own");
  expect(await h.session.listQuestions()).toEqual([original]);
  block = false;
  await h.end("Stop", "own");
  expect(await h.session.listQuestions()).toEqual([]);
});

test.each([
  "Stop",
  "StopFailure",
] as const)("C-QUESTION-03 a %s capture cannot close a question replaced during its hook callback", async (ending) => {
  let dispatch!: Parameters<ClaudeHookBridgeFactory>[3];
  const factory = currentClaudeHookBridgeFactory();
  setHookBridgeFactoryForTests((...args) => {
    dispatch = args[3];
    return factory(...args);
  });
  const h = await questionTurnSession();
  const original = await h.ask("native", "own");
  let replacement: ReturnType<typeof dispatch> | undefined;
  h.session.on("hook", (event) => {
    if (event.hook_event_name !== ending) return;
    replacement = dispatch({
      ...event,
      hook_event_name: "PermissionRequest",
      tool_name: "AskUserQuestion",
      tool_use_id: "native",
      tool_input: { questions: nativeQuestions },
    });
  });
  await h.end(ending, "own");
  await replacement;
  await h.show(fixture("questions"));
  const [successor] = await h.session.listQuestions();
  expect(successor?.questions[0]?.prompt).toBe(nativeQuestions[0]!.question);
  expect(successor?.id).not.toBe(original.id);
});
