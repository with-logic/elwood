/** Authenticated hook and native transcript authorship through the real session (PRD §5.4). */
import { renameSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import type { ElwoodActivityEvent } from "../../src/core/activity/index.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { nativeUser, tmpFile, writeRecords } from "../unit/claude-transcript-helpers.ts";

const text = "<task-notification>local fixture</task-notification>";
const turnId = "fixture-prompt";
type NativeMessage = Extract<ElwoodActivityEvent, { kind: "user_message" }>;
afterEach(resetAdapters);

test.each([
  { source: "system", kind: "task-notification", origin: "harness" },
  { source: "typed", kind: "human", origin: undefined },
] as const)("C-API-74 a $source record determines the origin after the raw hook", async ({
  source,
  kind,
  origin,
}) => {
  const file = tmpFile();
  writeRecords(file);
  const { facade, cwd, helper } = createFacadeFixture("claude");
  const live = await facade.start();
  const hooks = nativeHooks("claude", live, cwd, helper.ptys[0]!);
  const order: string[] = [];
  const messages: NativeMessage[] = [];
  live.on("hook", (event) => {
    if (event.hook_event_name === "UserPromptSubmit") order.push("hook");
  });
  live.on("activity", (event) => {
    if (event.kind !== "user_message") return;
    messages.push(event);
    order.push("activity");
  });
  try {
    await hooks.hook({
      hook_event_name: "UserPromptSubmit",
      prompt_id: turnId,
      transcript_path: file,
      prompt: text,
    });
    expect(order).toEqual(["hook"]);
    writeRecords(file, { ...nativeUser(turnId, text), promptSource: source, origin: { kind } });
    await hooks.hook({
      hook_event_name: "Stop",
      prompt_id: turnId,
      transcript_path: file,
      stop_hook_active: false,
      last_assistant_message: "",
    });
    expect(order).toEqual(["hook", "activity"]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ kind: "user_message", source: "hook", turnId, text });
    expect(messages[0]?.promptProvenance?.origin).toBe(origin);
    expect(messages[0]?.sendId).toBeUndefined();
  } finally {
    await facade.teardown();
  }
});

test("C-API-74 subagent and closed transcripts cannot stage main prompt activity", () => {
  const file = tmpFile();
  writeRecords(file);
  const watcher = new ClaudeTranscriptWatcher("session", () => undefined);
  const publish = () => {
    throw new Error("an ineligible transcript must not publish");
  };
  try {
    expect(watcher.deferTaskPrompt(file, turnId, text, publish)).toBeUndefined();
    watcher.observe(file, false, undefined, true);
    expect(watcher.deferTaskPrompt(file, turnId, text, publish)).toBeUndefined();
  } finally {
    watcher.finish();
  }
  expect(watcher.deferTaskPrompt(file, turnId, text, publish)).toBeUndefined();
});

test("C-API-74 a larger replacement at the same transcript path cannot prove authorship", () => {
  const file = tmpFile();
  const earlier = nativeUser("earlier", "first message");
  writeRecords(file, earlier);
  const watcher = new ClaudeTranscriptWatcher("session", () => undefined);
  const publish = vi.fn();
  try {
    watcher.observe(file);
    watcher.deferTaskPrompt(file, turnId, text, publish)!(false);
    renameSync(file, `${file}.previous`);
    writeRecords(file, earlier, {
      ...nativeUser(turnId, text),
      promptSource: "system",
      origin: { kind: "task-notification" },
    });
    watcher.scan();
    expect(publish.mock.calls).toEqual([[false]]);
  } finally {
    watcher.finish();
  }
});
