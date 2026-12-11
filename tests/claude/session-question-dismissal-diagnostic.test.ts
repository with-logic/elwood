/** Isolate status-listener failures during transcript-owned question dismissal (C-QUESTION-06). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import type { ElwoodWarningEvent } from "../../src/index.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { tempDir } from "./helpers.ts";
import { idleFrame } from "./question-recovery-fixture.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeQuestionSessions();
});

test("C-QUESTION-06 a dismissal status listener failure is diagnosed and transcript delivery continues", async () => {
  const observe = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  const h = await questionSession(singleQuestionToolInput, undefined, "question-1");
  const transcript = join(tempDir(), "transcript.jsonl");
  writeFileSync(transcript, "");
  await h.hook("PermissionRequest", { prompt_id: "prompt-1", transcript_path: transcript });
  await h.show(fixture("freeform-questions"));
  h.pty.emitData(idleFrame);
  await h.session.terminal.settled();
  expect(h.session.status).toBe("blocked");
  expect(await h.session.listQuestions()).toHaveLength(1);

  const privateMessage = "private question status listener error";
  const observed: string[] = [];
  const warnings: ElwoodWarningEvent[] = [];
  h.session.on("status", ({ status }) => {
    if (status === "ready") throw new Error(privateMessage);
  });
  h.session.on("activity", (event) => {
    if (event.source === "transcript") observed.push(event.kind);
  });
  h.session.on("warning", (warning) => warnings.push(warning));
  const dismissal = readFileSync(
    new URL("../fixtures/claude-2.1.345/questions/escape-result.jsonl", import.meta.url),
    "utf8",
  );
  const reply = { type: "assistant", message: { content: [{ type: "text", text: "Next" }] } };
  appendFileSync(transcript, `${dismissal.trimEnd()}\n${JSON.stringify(reply)}\n`);
  const watcher = observe.mock.contexts[0];
  if (!(watcher instanceof ClaudeTranscriptWatcher)) throw new Error("Missing watcher");
  await watcher.pollOnceForTests();

  expect(h.session.status).toBe("ready");
  expect(await h.session.listQuestions()).toEqual([]);
  expect(observed).toEqual(["tool_result", "assistant_message"]);
  await expect
    .poll(() => warnings.map(({ code }) => code))
    .toEqual(["claude_transcript_turn_observer_error"]);
  expect(JSON.stringify(warnings)).not.toContain(privateMessage);
});
