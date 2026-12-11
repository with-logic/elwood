/** Startup readiness and caller decisions cannot release messages into Claude’s active turn. */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { startClaude } from "../../src/index.ts";
import { holdStartup } from "../helpers/startup-frame.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { installFakes, ptys, tempDir } from "./helpers.ts";
import { delivery, heldMessage, idleFrame } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { questionTurnSession } from "./question-turn-helpers.ts";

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
    expect(await session.listQuestions()).toHaveLength(1);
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
  const dispatch = (hook_event_name: string, fields: Record<string, unknown>) =>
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
  const statuses: string[] = [];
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
    expect(await session.listQuestions()).toHaveLength(1);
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

test.each([
  "ready",
  "running",
] as const)("C-QUESTION-03 a direct answer from %s keeps queued input until its owning Stop", async (initial) => {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const h = await questionTurnSession({
    PreToolUse: {
      AskUserQuestion: async () => {
        entered.resolve();
        await finish.promise;
        return {
          permissionDecision: "allow",
          updatedInput: { answers: { "Which test note?": "Brief (short)" } },
        };
      },
    },
  });
  await h.idle();
  await expect.poll(() => h.session.status).toBe("ready");
  if (initial === "running") {
    await h.session.sendMessage("current turn");
    await h.hook("UserPromptSubmit", { prompt_id: "turn", prompt: "current turn" });
  }
  expect(h.session.status).toBe(initial);
  const priorWrites = [...h.pty.writes];
  const pending = h.hook("PreToolUse", { tool_use_id: "owner", prompt_id: "turn" });
  try {
    await entered.promise;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const sent = h.session.sendMessage(heldMessage);
    void sent.catch(() => undefined);
    finish.resolve();
    await pending;
    expect(h.session.status).toBe("running");
    expect(await h.session.listQuestions()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.pty.writes).toEqual(priorWrites);
    await h.end("Stop", "turn");
    h.pty.emitData(idleFrame);
    await vi.advanceTimersByTimeAsync(100);
    await h.session.terminal.settled();
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    expect(h.pty.writes).toEqual([...priorWrites, ...delivery]);
  } finally {
    finish.resolve();
    await pending;
  }
});
