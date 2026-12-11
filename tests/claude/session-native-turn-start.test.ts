/** Native Claude turns hold queued messages before a spinner or caller submit (PRD §5.3). */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeNativeTurns } from "../../src/claude/session/native-turns/ownership.ts";
import { resetFakes } from "./helpers.ts";
import {
  captureClaudeScan,
  readClaudeSurveyUserTextRecords,
  startPromptActivitySession,
  user,
} from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetFakes();
});
const stop = (prompt_id: string) => ({
  hook_event_name: "Stop",
  prompt_id,
  stop_hook_active: false,
});

const recordedTask = readClaudeSurveyUserTextRecords("background-command.code-mode-off").find(
  (record) => record["rowSource"] === "recorded" && record["turnOrigin"] === "task_notification",
);
if (recordedTask === undefined) throw new Error("Missing Claude task-notification fixture record");

// Claude 2.1.341 system poll immediately before the poll_events attachment.
const systemPoll = {
  ...user("self-started", []),
  isMeta: true,
  isSidechain: false,
  outsideTextTurn: true,
  promptSource: "system",
  rowSource: "harness",
  turnOrigin: "system",
  turnPromptId: "self-started",
  message: { role: "user", content: [] },
};

const starts = [
  ["Code Mode poll", systemPoll],
  ["task notification", recordedTask],
] as const;

test.each(
  starts.flatMap(([shape, record]) =>
    [false, true].map((renderFirst) => ({ shape, record, renderFirst })),
  ),
)("C-TURN-01 a live $shape record binds its turn and holds the next message, rendered first=$renderFirst", async ({
  record,
  renderFirst,
}) => {
  const scan = captureClaudeScan();
  const { session, hook, pty, append } = await startPromptActivitySession();
  try {
    const send = () => session.sendMessage("queued for the next turn");
    let held: Promise<void> | undefined;
    if (renderFirst) {
      pty.emitData("\x1b]0;◐ Claude Code\x07");
      await session.terminal.settled();
      expect(session.statusDecisions().at(-1)?.evidence).toBe("rendered_turn_started");
      held = send();
      void held.catch(() => {});
    }
    append(record);
    scan();
    expect(session.status).toBe("running");
    expect(session.statusDecisions().at(-1)).toMatchObject({
      evidence: "transcript_turn_started",
      from: renderFirst ? "running" : "ready",
      to: renderFirst ? undefined : "running",
    });
    await hook(stop("earlier"));
    expect(session.status).toBe("running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    held ??= send();
    void held.catch(() => {});
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);
    await hook(stop(record.promptId));
    await vi.advanceTimersByTimeAsync(500);
    await held;
    expect(pty.writes).toEqual(["\x1b[200~queued for the next turn\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await session.kill();
  }
});

test("C-TURN-01 an unseen Stop supplies a missing start once and a later tool hook cannot reopen it", async () => {
  const { session, hook } = await startPromptActivitySession();
  try {
    await hook(stop("self"));
    await hook(stop("self"));
    await hook({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "pwd" },
      prompt_id: "self",
    });
    expect(session.status).toBe("ready");
    expect(
      session
        .statusDecisions()
        .filter((d) => d.evidence === "hook_turn_started" && d.to === "running"),
    ).toHaveLength(1);
  } finally {
    await session.kill();
  }
});

test("C-TURN-01 transcript metadata, inherited IDs, tool results and sidechains do not start a main-session turn", async () => {
  const scan = captureClaudeScan();
  const { session, append } = await startPromptActivitySession();
  try {
    append(
      { ...user("meta", "history"), isMeta: true },
      { ...systemPoll, outsideTextTurn: false },
      { ...systemPoll, turnPromptId: "other" },
      { ...systemPoll, promptSource: "caller" },
      { ...systemPoll, turnOrigin: "other" },
      { ...systemPoll, rowSource: "recorded" },
      { ...systemPoll, message: { role: "user", content: "harness notice" } },
      { ...systemPoll, message: { content: [] } },
      { ...user("side", "subtask"), isSidechain: true },
      { type: "user", parentUuid: "user-meta", message: { content: "inherited" } },
      { ...user("tool", [{ type: "tool_result", tool_use_id: "old", content: "complete" }]) },
      { type: "user", promptId: "malformed", message: { role: "assistant", content: [] } },
      { type: "user", promptId: "missing-message" },
      user("malformed-content", { text: "invalid native shape" }),
      { type: "attachment", promptId: "attachment", attachment: { type: "poll_events" } },
    );
    scan();
    expect(session.status).toBe("ready");
  } finally {
    await session.kill();
  }
});

test("C-TURN-01 a confirmed submit or a root tool hook starts work, but a blocked submit or a subagent hook does not", async () => {
  const { session, hook, submit } = await startPromptActivitySession();
  try {
    const refuse = session.on("hook:UserPromptSubmit", () => ({
      decision: "block",
      reason: "declined",
    }));
    await submit("declined", "declined");
    expect(session.status).toBe("ready");
    refuse();
    const blockStop = session.on("hook:Stop", () => ({ decision: "block", reason: "continue" }));
    await hook({ hook_event_name: "Stop", agent_id: "nested", prompt_id: "nested-stop" });
    expect(session.status).toBe("ready");
    await hook(stop("continued"));
    expect(session.status).toBe("running");
    await hook(stop("continued"));
    expect(session.status).toBe("running");
    blockStop();
    await hook(stop("continued"));
    expect(session.status).toBe("ready");
    const tool = {
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "pwd" },
    };
    await hook({ ...tool, agent_id: "nested", prompt_id: "other" });
    expect(session.status).toBe("ready");
    await hook({ ...tool, prompt_id: "root" });
    expect(session.status).toBe("running");
    await hook(stop("root"));
    await submit("accepted", "yes");
    expect(session.status).toBe("running");
    expect(session.statusDecisions().at(-1)?.evidence).toBe("hook_turn_started");
  } finally {
    await session.kill();
  }
});

test("C-TURN-01 C-HOOK-24 a retired prompt cannot become current again and a held guidance Stop may name a new prompt", () => {
  const turns = new ClaudeNativeTurns();
  expect(turns.start("x".repeat(1025))).toBe(false);
  expect(turns.start("first")).toBe(true);
  expect(turns.currentTurnId).toBe("first");
  expect(turns.canAcceptEnd(undefined)).toBe(true);
  expect(turns.canAcceptEnd("other")).toBe(false);
  turns.holdEnd("first");
  expect(turns.canAcceptEnd("new-guidance", true)).toBe(true);
  expect(turns.start(undefined)).toBe(true);
  expect(turns.currentTurnId).toBe("first");
  turns.ended("first");
  expect(turns.canAcceptEnd("first")).toBe(false);
  expect(turns.start("first")).toBe(false);
  turns.ended("x".repeat(1025));
  expect(turns.currentTurnId).toBeUndefined();
});
