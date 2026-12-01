/** Claude task publication and verified harness projection (PRD §5.4, C-API-74). */
import { expect, test, vi } from "vitest";
import type { ClaudeHookEventFor } from "../../src/claude/hooks/index.ts";
import { publishClaudeHookActivity } from "../../src/claude/session/prompt-activity.ts";
import type { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import { activityFromClaudeHook } from "../../src/core/activity/index.ts";
import { claudeApiUserActivity } from "../../src/core/activity/prompt-presentation.ts";

const session = "elwood-task";
const turnId = "native-task";
const text = "<task-notification>task complete</task-notification>";
const submit = {
  hook_event_name: "UserPromptSubmit",
  session_id: "claude-task",
  cwd: "/project",
  transcript_path: "/project/transcript.jsonl",
  prompt_id: turnId,
  prompt: text,
} satisfies ClaudeHookEventFor<"UserPromptSubmit">;
const ordinary = activityFromClaudeHook(session, submit);
const associated = claudeApiUserActivity(session, submit, {
  turnId,
  text,
  nativePrompt: text,
  sendId: "caller-send",
  promptProvenance: { origin: "api", input: "pasted" },
});
const { transcript_path: _path, ...withoutPath } = submit;

test.each([
  { event: withoutPath, activity: ordinary },
  { event: submit, activity: associated },
])("C-API-74 the publisher bypasses incomplete or API-associated prompts", ({
  event,
  activity,
}) => {
  const publish = vi.fn();
  const deferTaskPrompt = vi.fn();
  expect(publishClaudeHookActivity(event, activity, { deferTaskPrompt }, publish)).toBeUndefined();
  expect(deferTaskPrompt).not.toHaveBeenCalled();
  expect(publish.mock.calls).toEqual([[activity]]);
});

test("C-API-74 the publisher falls back immediately when the watcher declines the candidate", () => {
  const publish = vi.fn();
  const deferTaskPrompt = vi.fn(() => undefined);
  expect(publishClaudeHookActivity(submit, ordinary, { deferTaskPrompt }, publish)).toBeUndefined();
  expect(deferTaskPrompt).toHaveBeenCalledWith(
    submit.transcript_path,
    turnId,
    text,
    expect.any(Function),
  );
  expect(publish.mock.calls).toEqual([[ordinary]]);
});

test("C-API-74 the deferred publisher projects the complete confirmed harness activity", () => {
  const publish = vi.fn();
  const deferTaskPrompt: ClaudeTranscriptWatcher["deferTaskPrompt"] =
    (_path, _id, _text, emit) => (blocked) =>
      emit(!blocked);
  const finish = publishClaudeHookActivity(submit, ordinary, { deferTaskPrompt }, publish);
  expect(publish).not.toHaveBeenCalled();
  finish?.(false);
  expect(publish.mock.calls).toEqual([
    [
      {
        elwoodSessionId: session,
        agent: "claude",
        source: "hook",
        hookEventName: "UserPromptSubmit",
        kind: "user_message",
        label: "user",
        text,
        turnId,
        promptProvenance: { origin: "harness" },
        raw: submit,
      },
    ],
  ]);
});
