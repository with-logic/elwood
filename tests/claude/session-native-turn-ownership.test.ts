/** Native turn evidence belongs to one main-session submission (PRD §5.3). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { wireClaudeNativeTurns } from "../../src/claude/session/native-turns/observers.ts";
import type { ClaudeEventMap } from "../../src/core/types.ts";
import { TypedEmitter } from "../../src/events/emitter.ts";
import { resetFakes, tempDir } from "./helpers.ts";
import {
  captureClaudeScan,
  startPromptActivitySession,
  user,
} from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

test("C-TURN-01 screening a main submit ignores a nested submit and admits an independent transcript turn", async () => {
  const scan = captureClaudeScan();
  const { session, hook, submit, append } = await startPromptActivitySession();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  session.on("hook:UserPromptSubmit", async (event) => {
    if (event.prompt === "main") {
      entered.resolve();
      await release.promise;
      return { decision: "block", reason: "declined" };
    }
    return undefined;
  });
  const pending = submit("main", "main");
  try {
    await entered.promise;
    await hook({
      hook_event_name: "UserPromptSubmit",
      agent_id: "nested",
      prompt_id: "child",
      prompt: "child",
    });
    expect(session.status).toBe("ready");
    append(user("main", "main"), user("independent", "other task"));
    scan();
    expect(session.statusDecisions().at(-1)).toMatchObject({
      evidence: "transcript_turn_started",
      to: "running",
    });
    release.resolve();
    await pending;
    await hook({ hook_event_name: "Stop", prompt_id: "main" });
    expect(session.status).toBe("running");
    await hook({ hook_event_name: "Stop", prompt_id: "independent" });
    expect(session.status).toBe("ready");
  } finally {
    release.resolve();
    try {
      await pending;
    } finally {
      await session.kill();
    }
  }
});

test("C-TURN-01 only the first identified tool hook can claim a turn first seen on screen", async () => {
  const { session, hook, pty } = await startPromptActivitySession();
  const tool = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "pwd" } };
  try {
    pty.emitData("\x1b]0;◐ Claude Code\x07");
    await session.terminal.settled();
    await hook(tool);
    expect(session.statusDecisions().at(-1)?.evidence).toBe("rendered_turn_started");
    await hook({ ...tool, prompt_id: "own" });
    expect(session.statusDecisions().at(-1)).toMatchObject({
      evidence: "hook_turn_started",
      from: "running",
    });
    await hook({ ...tool, prompt_id: "other" });
    await hook({ hook_event_name: "Stop", prompt_id: "other" });
    expect(session.status).toBe("running");
    await hook({ hook_event_name: "Stop", prompt_id: "own" });
    expect(session.status).toBe("ready");
  } finally {
    await session.kill();
  }
});

test("a transcript row arriving before session construction still publishes assistant activity", () => {
  const path = join(tempDir(), "transcript.jsonl");
  writeFileSync(path, "");
  const emitter = new TypedEmitter<ClaudeEventMap>();
  const received = vi.fn();
  const emitWarnings = vi.fn();
  emitter.on("activity", received);
  const wired = wireClaudeNativeTurns(
    "early",
    emitter,
    () => undefined,
    () => ({ emitWarnings }),
  );
  try {
    emitter.emit("status", { elwoodSessionId: "early", status: "running" });
    wired.watcher.observe(path);
    const record = {
      type: "assistant",
      promptId: "before-session",
      message: { content: "early reply" },
    };
    appendFileSync(path, `${JSON.stringify(record)}\n`);
    wired.watcher.scan();
  } finally {
    wired.finishSafely();
  }
  expect(received).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "assistant_message",
      text: "early reply",
      turnId: "before-session",
    }),
  );
  expect(emitWarnings).not.toHaveBeenCalled();
});

test("C-TURN-01 an interrupt awaiting render cannot end work after a newer physical submission", async () => {
  const scan = captureClaudeScan();
  const { session, submit, pty, append } = await startPromptActivitySession();
  const permitPaint = Promise.withResolvers<void>();
  try {
    await submit("active", "own");
    // Let the next Enter reach the PTY while its concurrent repaint is still outstanding.
    const xterm = session.terminal.xterm;
    const draw = xterm.write.bind(xterm);
    vi.spyOn(xterm, "write").mockImplementationOnce((data, done) => {
      void permitPaint.promise.then(() => draw(data, done));
    });
    const write = pty.write.bind(pty);
    vi.spyOn(pty, "write").mockImplementation((data) => {
      write(data);
      if (data === "\r") {
        append({
          type: "user",
          promptId: "own",
          rowSource: "harness",
          interruptedMessageId: "message",
        });
        pty.emitData("\x1b]0;◐ Claude Code\x07");
        scan();
      }
    });
    await session.sendGuidance("follow-up");
    permitPaint.resolve();
    await session.terminal.settled();
    expect(pty.writes.at(-1)).toBe("\r");
    expect(session.status).toBe("running");
    expect(session.statusDecisions().map((decision) => decision.evidence)).not.toContain(
      "transcript_turn_ended",
    );
  } finally {
    permitPaint.resolve();
    await session.kill();
  }
});

test("C-TURN-01 a failure listener can submit newer input before the previous failure settles", async () => {
  const { session, hook, submit } = await startPromptActivitySession();
  try {
    await submit("first", "first");
    session.on("hook:StopFailure", async () => {
      await session.sendGuidance("next");
      return undefined;
    });
    await hook({ hook_event_name: "StopFailure", prompt_id: "first", error: "model_not_found" });
    expect(session.status).toBe("running");
    await submit("next", "second");
    await hook({ hook_event_name: "Stop", prompt_id: "second" });
    expect(session.status).toBe("ready");
  } finally {
    await session.kill();
  }
});
