/** A real Escape transcript can arrive before the PTY repaint or the final Stop (C-QUESTION-03). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import { isQuestions } from "../../src/claude/validate/tool-values.ts";
import { isRecord } from "../../src/core/predicates.ts";
import type { ElwoodQuestionEvent } from "../../src/index.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { composer, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { tempDir } from "./helpers.ts";
import { delivery, heldMessage, idleFrame } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

const readFixture = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const hooks = readFixture("../fixtures/claude-2.1.305/questions/freeform-hooks.json");
function recordedHook(index: number, name: "PreToolUse" | "PostToolUse") {
  const value: unknown = Array.isArray(hooks) ? hooks[index] : undefined;
  if (
    !isRecord(value) ||
    value["hook_event_name"] !== name ||
    value["tool_name"] !== "AskUserQuestion" ||
    !isRecord(value["tool_input"]) ||
    !isQuestions(value["tool_input"]["questions"])
  )
    throw new Error(`Missing recorded ${name} question hook`);
  return value;
}
const ask = recordedHook(0, "PreToolUse");
const answer = recordedHook(1, "PostToolUse");
const result = readFileSync(
  new URL("../fixtures/claude-2.1.345/questions/escape-result.jsonl", import.meta.url),
  "utf8",
);
afterEach(async () => {
  vi.restoreAllMocks();
  await disposeQuestionSessions();
});

test.each([
  "poll",
  "Stop",
  "composer",
  "answer",
] as const)("C-QUESTION-03 a recorded Claude question closes exactly once via %s", async (ending) => {
  const observe = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  const h = await questionSession(singleQuestionToolInput, undefined, "question-1");
  const events: ElwoodQuestionEvent[] = [];
  const transcript = join(tempDir(), "transcript.jsonl");
  writeFileSync(transcript, "");
  const identity = {
    tool_use_id: "question-1",
    prompt_id: "prompt-1",
    transcript_path: transcript,
  };
  h.session.on("question", (event) => events.push(event));
  try {
    await h.hook("PreToolUse", { ...ask, ...identity });
    await h.hook("PermissionRequest", identity);
    const [request] = await h.session.listQuestions();
    expect(request?.questions[0]?.prompt).toBe(singleQuestionToolInput.questions[0]!.question);
    expect(h.session.status).toBe("blocked");
    await h.show(fixture("freeform-questions"));
    expect(await h.session.listQuestions()).toEqual([request]);
    const sent = h.session.sendMessage(heldMessage);
    void sent.catch(() => undefined);
    expect(h.pty.writes).toEqual([]);
    if (ending === "answer") await h.hook("PostToolUse", { ...answer, ...identity });
    else {
      if (ending === "composer") {
        await h.show(composer());
        expect(await h.session.listQuestions()).toEqual([request]);
      }
      appendFileSync(transcript, result);
      if (ending !== "Stop") {
        const watcher = observe.mock.contexts[0];
        if (!(watcher instanceof ClaudeTranscriptWatcher)) throw new Error("Missing watcher");
        await watcher.pollOnceForTests();
      }
    }
    const stop = { prompt_id: "prompt-1", stop_hook_active: false, transcript_path: transcript };
    if (ending === "Stop") await h.hook("Stop", stop);
    expect(await h.session.listQuestions()).toEqual([]);
    // Escape has no Stop in the poll case. Its failed transcript result and native idle repaint
    // suffice to release queued input. A successful answer may resume work until Claude stops.
    if (ending === "answer") await h.hook("Stop", stop);
    h.pty.emitData(idleFrame);
    await h.session.terminal.settled();
    await sent;
    expect(h.session.status).not.toBe("blocked");
    expect(h.pty.writes).toEqual(delivery);
    expect(events).toEqual([
      expect.objectContaining({ phase: "raised", request }),
      expect.objectContaining({
        phase: "closed",
        request,
        reason: ending === "answer" ? "answered" : "cancelled",
      }),
    ]);
  } finally {
    await h.session.kill();
  }
});
