/** Startup readiness and caller decisions cannot release messages into Claude’s active turn. */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  type ClaudeHookEventName,
  type ElwoodSessionStatus,
  startClaude,
} from "../../src/index.ts";
import { holdStartup } from "../helpers/startup-frame.ts";
import {
  expectedSingleQuestionRequest,
  singleQuestionToolInput,
} from "../unit/questions/lifecycle-helpers.ts";
import { installFakes, ptys, tempDir } from "./helpers.ts";
import { delivery, heldMessage, idleFrame } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { directAnswer, pendingPreToolSession } from "./question-turn-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test("C-QUESTION-06 a permission hook received before startup completes still blocks the returned session", async () => {
  installFakes();
  const cwd = tempDir();
  const stateDir = tempDir();
  const startup = await holdStartup(() => startClaude({ cwd, stateDir }));
  try {
    const [elwoodSessionId] = readdirSync(join(stateDir, "sessions"));
    if (!elwoodSessionId) throw new Error("Missing session record during startup");
    await ptys[0]!.dispatchHook(
      elwoodSessionId,
      {
        cwd,
        session_id: "native",
        hook_event_name: "PermissionRequest",
        tool_name: "AskUserQuestion",
        tool_use_id: "owner",
        tool_input: singleQuestionToolInput,
      },
      stateDir,
    );
    startup.release();
    const session = await startup.starting;
    expect(session.status).toBe("blocked");
    expect(await session.listQuestions()).toMatchObject([expectedSingleQuestionRequest]);
    expect(ptys[0]!.writes).toEqual([]);
  } finally {
    await startup.settle();
    await (await startup.starting).kill();
    vi.restoreAllMocks();
  }
});

test("C-QUESTION-03 InstructionsLoaded during a pending question cannot publish ready or drain startup input", async () => {
  installFakes();
  const cwd = tempDir();
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const session = await startClaude({
    cwd,
    hooks: {
      PreToolUse: {
        AskUserQuestion: async () => {
          entered.resolve();
          await finish.promise;
        },
      },
    },
  });
  const pty = ptys[0]!;
  const dispatch = (hook_event_name: ClaudeHookEventName, fields: Record<string, unknown>) =>
    pty.dispatchHook(session.elwoodSessionId, {
      session_id: "native",
      cwd,
      hook_event_name,
      ...fields,
    });
  const identity = {
    tool_name: "AskUserQuestion",
    tool_input: singleQuestionToolInput,
    tool_use_id: "owner",
    prompt_id: "turn",
  };
  const statuses: ElwoodSessionStatus[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  const sent = session.sendMessage(heldMessage);
  void sent.catch(() => undefined);
  const pending = dispatch("PreToolUse", identity);
  try {
    await entered.promise;
    expect(session.status).toBe("blocked");
    await dispatch("InstructionsLoaded", {
      file_path: "/tmp/CLAUDE.md",
      memory_type: "Project",
      load_reason: "session_start",
    });
    expect(session.status).toBe("blocked");
    expect(statuses).not.toContain("ready");
    expect(await session.listQuestions()).toEqual([]);
    expect(pty.writes).toEqual([]);
    finish.resolve();
    await pending;
    await dispatch("PermissionRequest", identity);
    expect(await session.listQuestions()).toMatchObject([expectedSingleQuestionRequest]);
    expect(pty.writes).toEqual([]);
    await dispatch("Stop", { prompt_id: "turn", stop_hook_active: false });
    pty.emitData(idleFrame);
    await session.terminal.settled();
    await sent;
    expect(pty.writes).toEqual(delivery);
  } finally {
    finish.resolve();
    await pending;
    await session.kill();
  }
});

async function observeDirectAnswerThroughStop(
  h: Awaited<ReturnType<typeof pendingPreToolSession>>,
) {
  const priorWriteCount = h.pty.writes.length;
  const pending = h.hook("PreToolUse", { tool_use_id: "owner", prompt_id: "turn" });
  try {
    await h.entered;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const sent = h.session.sendMessage(heldMessage);
    void sent.catch(() => undefined);
    h.finish();
    await pending;
    const afterAnswer = { status: h.session.status, questions: await h.session.listQuestions() };
    const { answers } = directAnswer.updatedInput;
    await h.hook("PostToolUse", {
      tool_use_id: "owner",
      prompt_id: "turn",
      tool_input: { ...singleQuestionToolInput, answers },
      tool_response: { answers },
    });
    await vi.advanceTimersByTimeAsync(1_000);
    const afterToolResult = {
      status: h.session.status,
      writes: h.pty.writes.slice(priorWriteCount),
    };
    await h.end("Stop", "turn");
    h.pty.emitData(idleFrame);
    await vi.advanceTimersByTimeAsync(100);
    await h.session.terminal.settled();
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    return { afterAnswer, afterToolResult, writesAfterStop: h.pty.writes.slice(priorWriteCount) };
  } finally {
    h.finish();
    await pending;
  }
}

const expectedDirectAnswer = {
  afterAnswer: { status: "running", questions: [] },
  afterToolResult: { status: "running", writes: [] },
  writesAfterStop: delivery,
};

test("C-QUESTION-03 a direct answer from ready keeps queued input until its owning Stop", async () => {
  const h = await pendingPreToolSession(directAnswer);
  expect(await observeDirectAnswerThroughStop(h)).toEqual(expectedDirectAnswer);
});

test("C-QUESTION-03 a direct answer during a submitted turn keeps queued input until its owning Stop", async () => {
  const h = await pendingPreToolSession(directAnswer);
  await h.session.sendMessage("current turn");
  await h.hook("UserPromptSubmit", { prompt_id: "turn", prompt: "current turn" });
  expect(h.session.status).toBe("running");
  expect(await observeDirectAnswerThroughStop(h)).toEqual(expectedDirectAnswer);
});
