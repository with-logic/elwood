/** A successful Stop can drain an old question and synchronously start a new caller hook. */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  type ClaudeHookBridgeFactory,
  currentClaudeHookBridgeFactory,
  setHookBridgeFactoryForTests,
} from "../../src/claude/session/bridge.ts";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import type { ElwoodQuestionEvent } from "../../src/index.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { tempDir } from "./helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

const dismissal = readFileSync(
  new URL("../fixtures/claude-2.1.345/questions/escape-result.jsonl", import.meta.url),
  "utf8",
);
afterEach(async () => {
  vi.restoreAllMocks();
  await disposeQuestionSessions();
});

test.each([
  "first pass",
  "continuation",
] as const)("C-QUESTION-03 caller settlement preserves a successor opened in Stop's %s", async (pass) => {
  const observe = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  const factory = currentClaudeHookBridgeFactory();
  let dispatch!: Parameters<ClaudeHookBridgeFactory>[3];
  setHookBridgeFactoryForTests((...args) => {
    dispatch = args[3];
    return factory(...args);
  });
  const late = Promise.withResolvers<{ behavior: "deny" }>();
  const successor = Promise.withResolvers<undefined>();
  const path = join(tempDir(), "transcript.jsonl");
  writeFileSync(path, "");
  const fields = { transcript_path: path, tool_use_id: "question-1", prompt_id: "prompt-1" };
  const h = await questionSession(singleQuestionToolInput, {
    PreToolUse: {
      AskUserQuestion: (hook) =>
        hook["prompt_id"] === "next-turn" ? successor.promise : undefined,
    },
    PermissionRequest: { AskUserQuestion: () => late.promise },
  });
  const invoke = (name: string, promptId: string) =>
    dispatch({
      ...fields,
      cwd: h.pty.options.cwd,
      session_id: "native",
      hook_event_name: name,
      prompt_id: promptId,
      tool_name: "AskUserQuestion",
      tool_input: singleQuestionToolInput,
    });
  await invoke("PreToolUse", "prompt-1");
  const panel = fixture("freeform-questions");
  await h.show(panel);
  const [old] = await h.session.listQuestions();
  expect(old).toBeDefined();
  const oldDecision = invoke("PermissionRequest", "prompt-1");
  const events: ElwoodQuestionEvent[] = [];
  const opened = Promise.withResolvers<void>();
  let nextDecision: ReturnType<typeof dispatch> | undefined;
  h.session.on("question", (event) => {
    events.push(event);
    if (event.phase === "closed" && event.request === old && event.reason === "cancelled") {
      nextDecision = invoke("PreToolUse", "next-turn");
      opened.resolve();
    }
  });
  const watcher = observe.mock.contexts[0];
  if (!(watcher instanceof ClaudeTranscriptWatcher)) throw new Error("Missing watcher");
  watcher.stop();
  // Each pass reads at most 4 MiB. Complete filler records emit no activity.
  if (pass === "continuation") appendFileSync(path, `"${"x".repeat(256 * 1024 - 3)}"\n`.repeat(17));
  appendFileSync(path, dismissal);
  try {
    await h.hook("Stop", { ...fields, stop_hook_active: false });
    await opened.promise;
    late.resolve({ behavior: "deny" });
    await oldDecision;
    await h.show(panel);
    expect(await h.session.listQuestions()).toEqual([]);
    successor.resolve(undefined);
    await nextDecision;
    await h.show(panel);
    const [next] = await h.session.listQuestions();
    expect(next).toBeDefined();
    expect(next?.id).not.toBe(old?.id);
    expect(events).toEqual([
      expect.objectContaining({ phase: "closed", reason: "cancelled", request: old }),
      expect.objectContaining({ phase: "raised", request: next }),
    ]);
  } finally {
    late.resolve({ behavior: "deny" });
    successor.resolve(undefined);
    await Promise.all([oldDecision, nextDecision]);
  }
});
