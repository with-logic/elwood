/** A scanned question dismissal must leave readiness to the owning Stop (C-QUESTION-06, C-HOOK-24). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import {
  holdReasons,
  lastDecisionReason,
  runningWithGuidance,
} from "./guidance-session-helpers.ts";
import { ptys, resetFakes, tempDir } from "./helpers.ts";
import { delivery, heldMessage, idleFrame } from "./question-recovery-fixture.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

test("C-QUESTION-06 an idle question dismissed during Stop scanning waits for queued guidance before releasing ordinary input", async () => {
  const observe = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  const { session, submit, hook, stop } = await runningWithGuidance();
  try {
    await submit("note");
    const transcript = join(tempDir(), "claude.jsonl");
    writeFileSync(transcript, "");
    await hook("PermissionRequest", {
      tool_name: "AskUserQuestion",
      tool_input: singleQuestionToolInput,
      tool_use_id: "question-1",
      prompt_id: "p1",
      transcript_path: transcript,
    });
    expect(await session.listQuestions()).toHaveLength(1);
    const pty = ptys[0]!;
    pty.emitData(`${idleFrame}\x1b]0;✳ Claude Code\x07`);
    await session.terminal.settled();
    expect(session.status).toBe("blocked");
    const before = pty.writes.length;
    const queued = session.sendMessage(heldMessage);
    void queued.catch(() => undefined);
    const watcher = observe.mock.contexts.at(-1);
    if (!(watcher instanceof ClaudeTranscriptWatcher))
      throw new Error("Missing transcript watcher");
    watcher.stop(); // Only this Stop's scan can publish the committed result.
    const escapeResult = readFileSync(
      new URL("../fixtures/claude-2.1.345/questions/escape-result.jsonl", import.meta.url),
      "utf8",
    );
    appendFileSync(transcript, escapeResult.replace("prompt-1", "p1"));
    const endings: string[] = [];
    session.on("question", (event) => {
      if (event.phase === "closed") endings.push(event.reason);
    });
    const statuses: string[] = [];
    session.on("status", ({ status }) => statuses.push(status));
    await hook("Stop", { prompt_id: "p1", stop_hook_active: false, transcript_path: transcript });
    expect(await session.listQuestions()).toEqual([]);
    expect(endings).toEqual(["cancelled"]);
    expect(statuses).not.toContain("ready");
    expect(session.status).toBe("running");
    expect(lastDecisionReason(session)).toBe(holdReasons.queued);
    expect(pty.writes.slice(before)).toEqual([]);
    await stop("q1");
    await queued;
    expect(pty.writes.slice(before)).toEqual(delivery);
  } finally {
    await session.teardown();
  }
});
