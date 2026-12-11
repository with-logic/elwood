/** Hold ordinary input while the owning Stop decides how to end its question (C-QUESTION-03). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import { claudeWorkingComposer } from "../fixtures/claude-working-composer.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { runningWithGuidance } from "./guidance-session-helpers.ts";
import { ptys, tempDir } from "./helpers.ts";
import { delivery, heldMessage, idleFrame } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await disposeQuestionSessions();
});

const escapeResult = readFileSync(
  new URL("../fixtures/claude-2.1.345/questions/escape-result.jsonl", import.meta.url),
  "utf8",
);

type StopDecision = { decision: "block"; reason: string } | undefined;

async function stopWithDismissedQuestion() {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<StopDecision>();
  const watch = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  const h = await questionSession(singleQuestionToolInput, {
    Stop: (event) => {
      if (event["prompt_id"] !== "prompt-1") return undefined;
      entered.resolve();
      return decision.promise;
    },
  });
  const path = join(tempDir(), "transcript.jsonl");
  writeFileSync(path, "");
  const fields = { transcript_path: path, tool_use_id: "question-1", prompt_id: "prompt-1" };
  await h.hook("UserPromptSubmit", { ...fields, prompt: "Ask me a question" });
  await h.hook("PermissionRequest", fields);
  await h.show(fixture("freeform-questions"));
  const question = (await h.session.listQuestions())[0];
  if (!question) throw new Error("Missing native question");
  const pending = h.hook("Stop", { ...fields, stop_hook_active: false });
  const finish = async (answer?: StopDecision) => {
    decision.resolve(answer);
    await pending;
  };
  await entered.promise;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const queued = h.session.sendMessage(heldMessage);
  void queued.catch(() => undefined);
  try {
    appendFileSync(path, escapeResult);
    const watcher = watch.mock.contexts[0];
    if (!(watcher instanceof ClaudeTranscriptWatcher)) throw new Error("Missing watcher");
    await watcher.pollOnceForTests();
    h.pty.emitData(idleFrame);
    await vi.advanceTimersByTimeAsync(100);
    await h.session.terminal.settled();
    await vi.advanceTimersByTimeAsync(1_000);
    return { ...h, queued, finish };
  } catch (error) {
    await finish();
    throw error;
  }
}

test("C-QUESTION-03 a recorded dismissal cannot release the queue during the owning Stop callback", async () => {
  const h = await stopWithDismissedQuestion();
  try {
    expect(await h.session.listQuestions()).toEqual([]);
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toEqual([]);

    h.pty.emitData(nativeFrameOutput(claudeWorkingComposer("working-empty")));
    await vi.advanceTimersByTimeAsync(100);
    await h.session.terminal.settled();
    h.pty.emitData(`${idleFrame}\x1b]0;✳ Claude Code\x07`);
    await vi.advanceTimersByTimeAsync(100);
    await h.session.terminal.settled();
    expect(h.session.statusDecisions()).toContainEqual(
      expect.objectContaining({
        evidence: "rendered_turn_ended",
        reason: "ignored: the owning question Stop is pending",
      }),
    );
    expect(h.pty.writes).toEqual([]);

    await h.finish();
    await vi.advanceTimersByTimeAsync(1_000);
    await h.queued;
    expect(h.pty.writes).toEqual(delivery);
  } finally {
    await h.finish();
  }
});

test("C-QUESTION-03 a vetoed Stop leaves a dismissed question's turn running until a later Stop", async () => {
  const h = await stopWithDismissedQuestion();
  try {
    await h.finish({ decision: "block", reason: "Keep working" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toEqual([]);

    await h.hook("Stop", { stop_hook_active: true });
    await vi.advanceTimersByTimeAsync(1_000);
    await h.queued;
    expect(h.pty.writes).toEqual(delivery);
  } finally {
    await h.finish();
  }
});

test("C-QUESTION-03 a successor Stop can drain the queue while the dismissed turn's callback is still pending", async () => {
  const h = await stopWithDismissedQuestion();
  try {
    await h.hook("UserPromptSubmit", { prompt_id: "next", prompt: "Successor" });
    await h.hook("Stop", { prompt_id: "next", stop_hook_active: false });
    await vi.advanceTimersByTimeAsync(1_000);
    await h.queued;
    expect(h.pty.writes).toEqual(delivery);

    await h.finish();
    expect(h.pty.writes).toEqual(delivery);
  } finally {
    await h.finish();
  }
});

test("C-QUESTION-03 an owning Stop applies its queued guidance hold after scanning a dismissal", async () => {
  const watch = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  const { session, submit, hook, stop } = await runningWithGuidance();
  try {
    await submit("note");
    const path = join(tempDir(), "claude.jsonl");
    writeFileSync(path, "");
    await hook("PermissionRequest", {
      tool_name: "AskUserQuestion",
      tool_input: singleQuestionToolInput,
      tool_use_id: "question-1",
      prompt_id: "p1",
      transcript_path: path,
    });
    const pty = ptys[0]!;
    const picker = fixture("freeform-questions");
    pty.emitData(
      `\x1b[2J\x1b[H${picker.lines.join("\r\n")}\x1b[${picker.cursorRow + 1};1H\x1b]0;✳ Claude Code\x07`,
    );
    await session.terminal.settled();
    expect(await session.listQuestions()).toHaveLength(1);
    const before = pty.writes.length;
    const queued = session.sendMessage(heldMessage);
    void queued.catch(() => undefined);
    const watcher = watch.mock.contexts[0];
    if (!(watcher instanceof ClaudeTranscriptWatcher)) throw new Error("Missing watcher");
    watcher.stop();
    appendFileSync(path, escapeResult.replace("prompt-1", "p1"));
    await hook("Stop", { prompt_id: "p1", stop_hook_active: false, transcript_path: path });
    pty.emitData(idleFrame);
    await session.terminal.settled();
    expect(await session.listQuestions()).toEqual([]);
    expect(session.status).toBe("running");
    expect(pty.writes.slice(before)).toEqual([]);
    await stop("q1");
    await queued;
    expect(pty.writes.slice(before)).toEqual(delivery);
  } finally {
    await session.teardown();
  }
});
