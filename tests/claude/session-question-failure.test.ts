/** Question closure follows public failure delivery and reports transcript observer faults (PRD §5.4, §5.10). */
import { afterEach, expect, test, vi } from "vitest";
import {
  type ClaudeHookBridgeFactory,
  currentClaudeHookBridgeFactory,
  setHookBridgeFactoryForTests,
} from "../../src/claude/session/bridge.ts";
import type { ElwoodWarningEvent } from "../../src/index.ts";
import { composer, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { resetFakes } from "./helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";
import { startActivitySession, user } from "./session-user-activity-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test("C-QUESTION-03 failure reaches every observer before the question closes and ready drains queued input", async () => {
  const h = await questionSession(singleQuestionToolInput, undefined, "native");
  await h.show(composer());
  await h.hook("PermissionRequest", { prompt_id: "own" });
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
  await h.hook("StopFailure", { prompt_id: "own", error: "rate_limit" });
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

test("C-QUESTION-03 StopFailure preserves a question replaced during the raw hook callback", async () => {
  let dispatch!: Parameters<ClaudeHookBridgeFactory>[3];
  const factory = currentClaudeHookBridgeFactory();
  setHookBridgeFactoryForTests((...args) => {
    dispatch = args[3];
    return factory(...args);
  });
  const h = await questionSession(singleQuestionToolInput, undefined, "native");
  await h.hook("PermissionRequest", { prompt_id: "own" });
  const [original] = await h.session.listQuestions();
  let replacement: ReturnType<typeof dispatch> | undefined;
  h.session.on("hook", (event) => {
    if (event.hook_event_name !== "StopFailure") return;
    replacement = dispatch({
      ...event,
      hook_event_name: "PermissionRequest",
      tool_name: "AskUserQuestion",
      tool_use_id: "native",
      tool_input: {
        questions: [{ ...singleQuestionToolInput.questions[0], question: "A new question?" }],
      },
    });
  });
  await h.hook("StopFailure", { prompt_id: "own", error: "rate_limit" });
  await replacement;
  const [successor] = await h.session.listQuestions();
  expect(successor?.questions[0]?.prompt).toBe("A new question?");
  expect(successor?.id).not.toBe(original?.id);
  expect(h.session.status).toBe("blocked");
});

test("C-QUESTION-03 a subagent failure sharing the parent prompt remains observable and leaves its question held", async () => {
  const h = await questionSession(singleQuestionToolInput, undefined, "native");
  await h.hook("PermissionRequest", { prompt_id: "parent" });
  const original = await h.session.listQuestions();
  const failures: string[] = [];
  h.session.on("activity", (event) => {
    if (event.kind === "turn_failure") failures.push(event.label);
  });
  await h.hook("StopFailure", { agent_id: "child", prompt_id: "parent", error: "rate_limit" });
  expect(failures).toHaveLength(1);
  expect(h.session.status).toBe("blocked");
  expect(await h.session.listQuestions()).toEqual(original);
});

test("C-QUESTION-03 the transcript poll reports a throwing status listener during question dismissal", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const { session, hook, append } = await startActivitySession();
  try {
    await hook({
      hook_event_name: "InstructionsLoaded",
      file_path: "/tmp/rules",
      memory_type: "Project",
      load_reason: "session_start",
    });
    await hook({
      hook_event_name: "PermissionRequest",
      tool_name: "AskUserQuestion",
      tool_input: singleQuestionToolInput,
      tool_use_id: "native",
    });
    expect(session.status).toBe("blocked");
    const warnings: ElwoodWarningEvent[] = [];
    session.on("warning", (warning) => warnings.push(warning));
    session.on("status", ({ status }) => {
      if (status === "running") throw new TypeError("private observer error");
    });
    const delivered = Promise.withResolvers<void>();
    session.on("activity", (event) => {
      if (event.kind === "tool_result") delivered.resolve();
    });
    append(
      user("active", [
        { type: "tool_result", tool_use_id: "native", is_error: true, content: "rejected" },
      ]),
    );
    vi.advanceTimersByTime(500);
    await delivered.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(await session.listQuestions()).toEqual([]);
    expect(warnings.filter(({ code }) => code === "transcript_poll_stopped")).toMatchObject([
      { phase: "poll", reason: "TypeError" },
    ]);
  } finally {
    await session.kill();
    resetFakes();
  }
});
