/** Replay both orderings of Claude's Escape result and terminal repaint (C-QUESTION-03). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import type { ClaudeHookHandlers, ElwoodSessionStatus } from "../../src/index.ts";
import { compactFrame, compactQuestions } from "../unit/questions/compact-fixture.ts";
import { frame } from "../unit/questions/helpers.ts";
import { composer } from "../unit/questions/lifecycle-helpers.ts";
import { tempDir } from "./helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeQuestionSessions();
});

async function openQuestion(hooks?: ClaudeHookHandlers) {
  const observe = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  const h = await questionSession({ questions: compactQuestions }, hooks);
  const transcript = join(tempDir(), "transcript.jsonl");
  writeFileSync(transcript, "");
  const predecessor = { prompt_id: "prompt-1", transcript_path: transcript };
  const question = { ...predecessor, tool_use_id: "question-1" };
  await h.hook("UserPromptSubmit", { ...predecessor, prompt: "Ask a question" });
  await h.hook("PreToolUse", question);
  await h.hook("PermissionRequest", question);
  await h.show(compactFrame);
  return { ...h, observe, transcript };
}
type Replay = Awaited<ReturnType<typeof openQuestion>>;

async function pollEscape({ observe, transcript }: Replay): Promise<void> {
  appendFileSync(
    transcript,
    readFileSync(
      new URL("../fixtures/claude-2.1.345/questions/escape-result.jsonl", import.meta.url),
      "utf8",
    ),
  );
  const watcher = observe.mock.contexts[0];
  if (!(watcher instanceof ClaudeTranscriptWatcher)) throw new Error("Missing watcher");
  await watcher.pollOnceForTests();
}

test("C-QUESTION-03 Escape restores ready after the picker repaints to idle", async () => {
  const h = await openQuestion();
  expect(h.session.status).toBe("blocked");
  await h.session.sendKeys("\x1b");
  await pollEscape(h);
  expect(await h.session.listQuestions()).toEqual([]);
  await h.show(compactFrame);
  expect(h.session.status).toBe("blocked");
  await h.show({ ...frame("Claude is repainting"), cursorRow: 0 });
  expect(h.session.status).toBe("blocked");
  await h.show(composer());
  expect(h.session.status).toBe("ready");
});

test("C-QUESTION-03 a settled idle repaint before the Escape result also restores ready", async () => {
  const h = await openQuestion();
  await h.session.sendKeys("\x1b");
  await h.show(composer());
  if (!(h.session instanceof ClaudeSessionImpl)) throw new Error("Missing live Claude session");
  h.session.submitEvidence("blocking_prompt_cleared");
  expect(h.session.status).toBe("blocked");
  await pollEscape(h);
  expect(h.session.status).toBe("ready");
});

test("C-QUESTION-03 a delayed Escape result preserves the already-working successor turn", async () => {
  // Once the successor is running, the predecessor's cancellation must leave its status alone.
  const h = await openQuestion();
  expect(await h.session.listQuestions()).toHaveLength(1);
  expect(h.session.status).toBe("blocked");
  await h.session.sendKeys("\x1b");
  await h.show(composer());
  await h.session.sendKeys("successor\r");
  await h.hook("UserPromptSubmit", {
    prompt_id: "prompt-2",
    transcript_path: h.transcript,
    prompt: "successor",
  });
  await h.show(frame("❯ \n  ⏵⏵ bypass permissions · esc to interrupt · ← for agents"));
  expect(h.session.status).toBe("running");
  expect(await h.session.listQuestions()).toHaveLength(1);

  const statuses: ElwoodSessionStatus[] = [];
  h.session.on("status", ({ status }) => statuses.push(status));
  await pollEscape(h);
  expect(await h.session.listQuestions()).toEqual([]);
  expect(statuses).toEqual([]);
  expect(h.session.status).toBe("running");
});

test("C-QUESTION-03 an idle paint from before a raw successor submission cannot clear Escape", async () => {
  const h = await openQuestion();
  await h.session.sendKeys("\x1b");
  await h.show(composer());
  await h.session.sendKeys("successor\r");
  await pollEscape(h);
  expect(h.session.status).toBe("blocked");
  await h.hook("UserPromptSubmit", { prompt_id: "prompt-2", prompt: "successor" });
  expect(h.session.status).toBe("running");
});

test("C-QUESTION-03 a working repaint after Escape restores running for the current turn", async () => {
  const h = await openQuestion();
  await h.session.sendKeys("\x1b");
  await pollEscape(h);
  const statuses: ElwoodSessionStatus[] = [];
  h.session.on("status", ({ status }) => statuses.push(status));
  await h.show(frame("❯ \n  ⏵⏵ bypass permissions · esc to interrupt · ← for agents"));
  expect(h.session.status).toBe("running");
  expect(statuses).toEqual(["running"]);
});

test("C-QUESTION-03 Escape cannot clear an independent permission prompt", async () => {
  const h = await openQuestion();
  await h.session.sendKeys("\x1b");
  await pollEscape(h);
  await h.show(frame("Do you want to run this?\n❯ 1. Yes\n  2. No\nEsc to cancel"));
  expect(h.session.status).toBe("blocked");
  await h.show(composer());
  expect(h.session.status).toBe("ready");
});

test("C-QUESTION-03 Escape for a predecessor leaves status alone during a newer submit hook", async () => {
  const entered = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<undefined>();
  const h = await openQuestion({
    UserPromptSubmit: ({ prompt }) => {
      if (prompt !== "successor") return undefined;
      entered.resolve();
      return accepted.promise;
    },
  });
  await h.session.sendKeys("\x1b");
  const successor = h.hook("UserPromptSubmit", { prompt_id: "prompt-2", prompt: "successor" });
  await entered.promise;
  try {
    await h.show(composer());
    await pollEscape(h);
    expect(h.session.status).toBe("blocked");
  } finally {
    accepted.resolve(undefined);
    await successor;
  }
  expect(h.session.status).toBe("running");
});

test.each([
  { first: "result", events: [pollEscape, showIdle] },
  { first: "repaint", events: [showIdle, pollEscape] },
])("C-QUESTION-03 Escape status listener failures use the question diagnostic with $first first", async ({
  events,
}) => {
  const h = await openQuestion();
  const warnings: Array<{ code: string; phase?: string }> = [];
  h.session.on("warning", (warning) => warnings.push(warning));
  h.session.on("status", ({ status }) =>
    status === "ready" ? Promise.reject(new Error("test observer")) : undefined,
  );
  await h.session.sendKeys("\x1b");
  for (const event of events) await event(h);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(h.session.status).toBe("ready");
  expect(warnings).toMatchObject([{ code: "question_observer_failed", phase: "status" }]);
});

function showIdle(h: Replay): Promise<void> {
  return h.show(composer());
}
