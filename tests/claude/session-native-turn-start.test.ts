/** Native Claude turns hold queued messages before a spinner or caller submit (PRD §5.3). */
import { afterEach, expect, test, vi } from "vitest";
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
  starts,
)("C-TURN-01 a live %s record starts an idle turn and holds the next message", async (_, record) => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  try {
    h.append(record);
    scan();
    expect(h.session.statusDecisions().at(-1)).toMatchObject({
      evidence: "transcript_turn_started",
      from: "ready",
      to: "running",
    });
    const held = h.session.sendMessage("queued for the next turn");
    void held.catch(() => {});
    await h.hook(stop("earlier"));
    expect(h.session.status).toBe("running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual([]);
    await h.hook(stop(record.promptId));
    await vi.advanceTimersByTimeAsync(500);
    await held;
    expect(h.pty.writes).toEqual(["\x1b[200~queued for the next turn\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test.each(
  starts,
)("C-TURN-01 a live %s record identifies a rendered turn and keeps its message queued", async (_, record) => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  try {
    h.pty.emitData("\x1b]0;◐ Claude Code\x07");
    await h.session.terminal.settled();
    expect(h.session.statusDecisions().at(-1)?.evidence).toBe("rendered_turn_started");
    const held = h.session.sendMessage("queued for the next turn");
    void held.catch(() => {});
    h.append(record);
    scan();
    expect(h.session.statusDecisions().at(-1)).toMatchObject({
      evidence: "transcript_turn_started",
      from: "running",
      to: undefined,
    });
    await h.hook(stop("earlier"));
    expect(h.session.status).toBe("running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual([]);
    await h.hook(stop(record.promptId));
    await vi.advanceTimersByTimeAsync(500);
    await held;
    expect(h.pty.writes).toEqual(["\x1b[200~queued for the next turn\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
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
