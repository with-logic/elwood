/** Replay the first-launch picker, raw answers and held message on Claude's fake PTY (C-E2E-30). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
import type { ClaudeSessionApi } from "../../src/index.ts";
import { firstLaunchKey } from "../e2e/claude-first-launch-answers.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

const picker = capturedFrame("claude-2.1.332/startup/theme-picker").trimEnd();
const notes = capturedFrame("claude-2.1.339/startup/security-notes-100").trimEnd();
const prompt = "Reply with the single word PONG and nothing else.";

async function firstFrame() {
  const replay = await start({ autotrust: true });
  const sent = replay.session.sendMessage(prompt);
  const settled = vi.fn();
  void sent.then(settled, settled);
  await replay.paint(picker);
  return { ...replay, sent, settled };
}

// The survey replaces paths and chat content with tokens. Restore only the fields used
// by this replay. Native prompt IDs, hook payloads and transcript structure stay together.
async function replayTurn(session: ClaudeSessionApi) {
  const transcript = join(session.cwd, "transcript.jsonl");
  writeFileSync(transcript, "");
  const survey = new URL(
    "../fixtures/claude-2.1.341/signals/plain-turn.code-mode-off.jsonl",
    import.meta.url,
  );
  const lines = readFileSync(survey, "utf8").trimEnd().split("\n");
  // Deliver UserPromptSubmit before Stop and preserve the intervening transcript writes.
  for (const line of lines) {
    const entry: unknown = JSON.parse(line, (key, value: unknown) => {
      if ((key === "prompt" || key === "content") && value === "<text:39>") return prompt;
      if ((key === "last_assistant_message" || key === "text") && value === "<text:2>")
        return "PONG";
      return value;
    });
    if (!(isSurveyEntry(entry) && isRecord(entry.detail))) continue;
    if (entry.source === "hook" && ["UserPromptSubmit", "Stop"].includes(entry.name)) {
      const result = await ptys[0]!.dispatchHook(session.elwoodSessionId, {
        ...entry.detail,
        cwd: session.cwd,
        transcript_path: transcript,
      });
      if (result.exitCode !== 0) throw new Error(`Replay failed to dispatch ${entry.name}`);
    } else if (entry.source === "log" && ["user", "assistant"].includes(entry.name)) {
      appendFileSync(transcript, `${JSON.stringify(entry.detail)}\n`);
    }
  }
}

test("C-E2E-30 raw Enter answers the two Claude onboarding screens before the queued message is submitted once and answered", async () => {
  const { session, paint, draw, activities, reports, statuses, warnings, writes, sent, settled } =
    await firstFrame();
  const submissions: string[] = [];
  session.on("hook", (hook) => {
    if (hook.hook_event_name === "UserPromptSubmit") submissions.push(hook.prompt);
  });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(session.status).toBe("blocked");
  expect(reports()).toEqual([
    "attention claude-unrecognized-startup",
    "unrecognized_startup initial_ready_deadline",
  ]);
  expect(activities.find((event) => event.kind === "unrecognized_startup")?.text).toBe(picker);
  expect(warnings.filter(({ code }) => code === "screen_unrecognized")).toMatchObject([
    { check: "startup_composer" },
  ]);
  expect(settled).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);

  async function answer(screen: string) {
    const shown = session.terminal.snapshot().text.trimEnd();
    expect(shown).toBe(screen);
    const key = firstLaunchKey(shown);
    if (key !== "\r") throw new Error("Expected a raw Enter on this first-launch screen");
    await session.sendKeys(key);
  }
  await answer(picker);
  expect(writes()).toEqual(["\r"]);
  await paint(notes);
  await answer(notes);
  expect(writes()).toEqual(["\r", "\r"]);
  expect(settled).not.toHaveBeenCalled();

  await draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual(["\r", "\r", paste(prompt), "\r"]);
  await sent;
  expect(statuses).toContain("ready");
  await replayTurn(session);
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual(["\r", "\r", paste(prompt), "\r"]);
  expect(submissions).toEqual([prompt]);
  expect(activities.filter((event) => event.kind === "user_message")).toMatchObject([
    { text: prompt },
  ]);
  expect(activities.filter((event) => event.kind === "assistant_message")).toMatchObject([
    { text: "PONG" },
  ]);
});

test("C-E2E-30 the 15-second backstop reports Claude's recorded picker again and holds all input", async () => {
  const { session, writes, reports, activities, warnings, settled } = await firstFrame();
  await vi.advanceTimersByTimeAsync(backstopMs - 1);
  expect(reports()).toEqual([
    "attention claude-unrecognized-startup",
    "unrecognized_startup initial_ready_deadline",
  ]);
  expect(warnings.map(({ code }) => code)).toEqual(["screen_unrecognized"]);
  expect(writes()).toEqual([]);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(warnings.filter(({ code }) => code === "initial_ready_backstop")).toMatchObject([
    { message: expect.stringContaining("within 15 seconds of the first frame") },
  ]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(activities.filter((event) => event.kind === "unrecognized_startup")).toMatchObject([
    { label: "initial_ready_deadline", text: picker },
    { label: "initial_ready_backstop", text: picker },
  ]);
  expect(session.terminal.snapshot().text.trimEnd()).toBe(picker);
  expect(session.status).toBe("blocked");
  expect(settled).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);
});
