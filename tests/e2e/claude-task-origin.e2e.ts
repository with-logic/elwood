/** Native Claude task authorship with a loopback provider (PRD §5.4, C-E2E-39). */
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ElwoodActivityEvent } from "../../src/index.ts";
import { openClaudeLoopback } from "./claude-loopback-session.ts";
import { backgroundTaskRequest, fixtureTaskGateway } from "./claude-task-loopback.ts";
import { waitFor } from "./wait-for.ts";

const enabled = process.env["ELWOOD_NATIVE_CLAUDE_ORIGIN_PROOF"] === "1";
const release = "2.1.332";
const binary = join(homedir(), ".local/share/claude/versions", release);
const humanPrompt = "<task-notification>Caller-authored local fixture</task-notification>";
type UserMessage = Extract<ElwoodActivityEvent, { readonly kind: "user_message" }>;
type NativeSubmit = { readonly turnId: string; readonly text: string };

test("C-E2E-39 Claude's native background task and caller text keep distinct authorship", {
  skip: enabled ? false : "set ELWOOD_NATIVE_CLAUDE_ORIGIN_PROOF=1 for the pinned local Claude",
  // The sequential readiness and evidence waits allow up to 62 seconds before teardown.
  timeout: 100_000,
}, async () => {
  const { session, close } = await openClaudeLoopback(fixtureTaskGateway(), {
    binary,
    release,
    allowBashFixture: true,
  });
  const messages: UserMessage[] = [];
  const taskSequence: string[] = [];
  let taskSubmit: NativeSubmit | undefined;
  let callerSubmit: NativeSubmit | undefined;
  session.on("hook", (event) => {
    if (event.hook_event_name !== "UserPromptSubmit") return;
    const turnId = event["prompt_id"];
    if (typeof turnId !== "string") return;
    if (event.prompt === humanPrompt) {
      callerSubmit = { turnId, text: event.prompt };
    } else if (event.prompt.includes("<task-notification>")) {
      taskSubmit = { turnId, text: event.prompt };
      taskSequence.push("hook");
    }
  });
  session.on("activity", (event) => {
    if (event.kind !== "user_message") return;
    messages.push(event);
    if (event.text !== humanPrompt && event.text.includes("<task-notification>"))
      taskSequence.push("activity");
  });
  try {
    await session.waitForStatus((status) => status === "ready", 20_000);
    await session.sendMessage(backgroundTaskRequest);
    const nativeTaskSubmit = await waitFor(
      () => taskSubmit,
      "the native background task hook",
      18_000,
    );
    const taskActivity = await waitFor(
      () => messages.find((message) => message.turnId === nativeTaskSubmit.turnId),
      "the native task's activity",
      3_000,
    );
    assert.equal(taskActivity.text, nativeTaskSubmit.text);
    assert.deepEqual(taskActivity.promptProvenance, { origin: "harness" });
    assert.equal(taskActivity.sendId, undefined);
    assert.deepEqual(taskSequence, ["hook", "activity"]);

    await session.waitForStatus((status) => status === "ready", 15_000);
    await session.sendKeys(humanPrompt);
    await session.sendKeys("\r");
    const nativeCallerSubmit = await waitFor(() => callerSubmit, "the caller's submit hook", 3_000);
    const human = await waitFor(
      () =>
        messages.find(
          (message) => message.source === "hook" && message.turnId === nativeCallerSubmit.turnId,
        ),
      "the caller's look-alike activity",
      3_000,
    );
    assert.equal(nativeCallerSubmit.text, humanPrompt);
    assert.equal(human.text, nativeCallerSubmit.text);
    assert.equal(human.promptProvenance, undefined);
    assert.equal(
      messages.filter((message) => message.turnId === nativeTaskSubmit.turnId).length,
      1,
    );
  } finally {
    await close();
  }
});
