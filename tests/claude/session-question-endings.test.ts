/** Restoring Claude readiness after native question dismissal, a missing result or a failed turn (C-QUESTION-03). */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import type { ElwoodActivityEvent, ElwoodWarningEvent } from "../../src/index.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { fixture } from "../unit/questions/helpers.ts";
import {
  composer,
  nativeQuestions,
  singleQuestionToolInput,
} from "../unit/questions/lifecycle-helpers.ts";
import { ptys, resetFakes } from "./helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";
import { startActivitySession, user } from "./session-user-activity-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test.each([
  false,
  true,
])("C-QUESTION-03 one idle repaint releases a missing native ending and delivers its held message (withdrawn=%s)", async (withdrawn) => {
  const h = await questionSession(
    { questions: nativeQuestions },
    {
      PreToolUse: { AskUserQuestion: () => ({ permissionDecision: "deny" }) },
    },
    "native",
  );
  const warnings: ElwoodWarningEvent[] = [];
  const activities: ElwoodActivityEvent[] = [];
  const statuses: string[] = [];
  h.session.on("warning", (event) => {
    if (event.code === "question_end_unconfirmed") warnings.push(event);
  });
  h.session.on("activity", (event) => {
    if (event.kind === "warning" && event.label === "question_end_unconfirmed")
      activities.push(event);
  });
  h.session.on("status", ({ status }) => statuses.push(status));
  await h.hook("PermissionRequest");
  expect(h.session.status).toBe("blocked");
  const send = h.session.sendMessage("held during question recovery");
  void send.catch(() => undefined);
  if (withdrawn) {
    await h.hook("PreToolUse");
    expect(h.session.status).toBe("running");
  } else {
    await h.show(fixture("questions"));
  }
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await h.session.listQuestions()).toHaveLength(withdrawn ? 0 : 1);
  expect(warnings).toEqual([]);
  expect(h.pty.writes).toEqual([]);
  h.pty.emitData(`\x1b[2J\x1b[H${claudeTty(composer().text)}`);
  await vi.advanceTimersByTimeAsync(100);
  await h.session.terminal.settled();
  await vi.advanceTimersByTimeAsync(29_899);
  expect(warnings).toEqual([]);
  expect(h.pty.writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(1000);
  const warning = {
    elwoodSessionId: h.session.elwoodSessionId,
    agent: "claude",
    source: "terminal",
    severity: "warning",
    code: "question_end_unconfirmed",
    raw: "question_end_unconfirmed",
    message:
      "Claude returned to its idle composer for 30 seconds without confirming the question's end. Elwood released the question.",
  };
  expect(warnings).toStrictEqual([warning]);
  expect(activities).toStrictEqual([
    {
      elwoodSessionId: h.session.elwoodSessionId,
      agent: "claude",
      source: "terminal",
      kind: "warning",
      label: "question_end_unconfirmed",
      text: warning.message,
      raw: warning,
    },
  ]);
  expect(await h.session.listQuestions()).toEqual([]);
  expect(statuses).toContain("ready");
  expect(h.pty.writes).toEqual(["\x1b[200~held during question recovery\x1b[201~", "\r"]);
  await send;
});

test("C-QUESTION-03 StopFailure with the matching prompt releases the native question and status", async () => {
  const h = await questionSession(singleQuestionToolInput, undefined, "native");
  await h.hook("PermissionRequest", { prompt_id: "own" });
  expect(h.session.status).toBe("blocked");
  await h.hook("StopFailure", { prompt_id: "other", error: "rate_limit" });
  expect(h.session.status).toBe("blocked");
  await h.hook("StopFailure", { prompt_id: "own", error: "rate_limit" });
  expect(h.session.status).toBe("ready");
  expect(await h.session.listQuestions()).toEqual([]);
});

test("C-QUESTION-03 a rejected transcript result arriving before the idle repaint releases a held turn", async () => {
  const observe = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  const { session, hook, append } = await startActivitySession();
  try {
    await hook({
      hook_event_name: "InstructionsLoaded",
      file_path: "/tmp/CLAUDE.md",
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
    const held = session.sendMessage("held until transcript dismissal");
    void held.catch(() => undefined);
    const pty = ptys[0]!;
    expect(pty.writes).toEqual([]);
    append(
      user("active", [
        { type: "tool_result", tool_use_id: "native", is_error: true, content: "rejected" },
      ]),
    );
    const watcher = observe.mock.contexts[0];
    if (!(watcher instanceof ClaudeTranscriptWatcher))
      throw new Error("Missing transcript watcher");
    watcher.scan();
    expect(await session.listQuestions()).toEqual([]);
    expect(pty.writes).toEqual([]);
    expect(session.status).toBe("running");
    pty.emitData(`\x1b[2J\x1b[H${claudeTty(composer().text)}`);
    await session.terminal.settled();
    await held;
    expect(pty.writes).toEqual(["\x1b[200~held until transcript dismissal\x1b[201~", "\r"]);
  } finally {
    observe.mockRestore();
    await session.kill();
    resetFakes();
  }
});

test("C-QUESTION-03 ending a Claude session closes its question and rejects its held message", async () => {
  const h = await questionSession(singleQuestionToolInput, undefined, "native");
  await h.hook("PermissionRequest");
  expect(await h.session.listQuestions()).toHaveLength(1);
  const pending = h.session.sendMessage("held across shutdown");
  const rejected = expect(pending).rejects.toMatchObject({ code: "session_not_running" });
  await h.hook("SessionEnd", { reason: "prompt_input_exit" });
  expect(await h.session.listQuestions()).toEqual([]);
  await h.session.kill();
  await rejected;
  expect(h.pty.writes.join("")).not.toContain("held across shutdown");
});
