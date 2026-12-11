/** Verify native Claude question closure and held-message delivery (PRD §5.10, C-QUESTION-03). */
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { record } from "../../src/core/activity/meta.ts";
import { parseVersion } from "../../src/core/versions.ts";
import { type ClaudeSessionApi, type ElwoodQuestionRequest, startClaude } from "../../src/index.ts";
import { notZsh, useExportingZdotdir } from "./exporting-zdotdir.ts";
import { cleanup, makeProject, skipIf, skipReason, skipTurns, waitFor } from "./helpers.ts";
import { claudeInstalled, pinInstalledClaude } from "./pinned/claude.ts";

const version = process.env["ELWOOD_QUESTION_CLAUDE_VERSION"];
const skip = skipIf(skipReason("claude"), skipTurns, notZsh);
let previousStopped = true;
// Keep the real PTYs sequential so the next case cannot race shutdown of the previous CLI.
for (const mode of ["0", "1"]) {
  for (const action of ["answer", "escape"] as const) {
    test(`C-QUESTION-03 Claude delivers the held message after ${action} in Code Mode ${mode}`, {
      skip,
      timeout: 180_000,
    }, async (t) => {
      assert.ok(previousStopped, "the preceding Claude session must finish shutdown");
      t.diagnostic(`Claude ${version ?? "on PATH"}`);
      const signal = t.signal;
      signal.throwIfAborted();
      if (version !== undefined) {
        assert.equal(parseVersion(version), version);
        assert.ok(claudeInstalled(version), "the requested Claude version must be installed");
        t.after(pinInstalledClaude(version));
      }
      const project = makeProject("claude");
      const env = { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: mode };
      const restore = useExportingZdotdir(
        project.cwd,
        `export CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=${mode}`,
      );
      let session: ClaudeSessionApi | undefined;
      try {
        session = await startClaude({
          ...project,
          model: "haiku",
          autotrust: true,
          permissionMode: "bypassPermissions",
          env,
        });
        const active = session;
        const message = `Reply only with MARKER-${action}. Do not use tools.`;
        const raised: ElwoodQuestionRequest[] = [];
        let toolId: string | undefined;
        let permitted = false;
        let nativeEnd = false;
        let stopped = false;
        const delivered: boolean[] = [];
        const offQuestion = active.on("question", (event) => {
          if (event.phase === "raised") raised.push(event.request);
        });
        const offActivity = active.on("activity", (event) => {
          if (
            action !== "escape" ||
            event.source !== "transcript" ||
            event.kind !== "tool_result" ||
            !toolId ||
            event.toolUseId !== toolId
          )
            return;
          const content = record(record(event.raw)["message"])["content"];
          if (Array.isArray(content))
            nativeEnd ||= content.some((item) => {
              const block = record(item);
              return (
                block["type"] === "tool_result" &&
                block["tool_use_id"] === toolId &&
                block["is_error"] === true
              );
            });
        });
        const offHook = active.on("hook", (hook) => {
          if (hook.hook_event_name === "PreToolUse" && hook.tool_name === "AskUserQuestion")
            toolId = hook.tool_use_id;
          if (hook.hook_event_name === "PermissionRequest" && hook.tool_name === "AskUserQuestion")
            permitted = true;
          if (
            action === "answer" &&
            hook.hook_event_name === "PostToolUse" &&
            hook.tool_name === "AskUserQuestion"
          )
            nativeEnd = toolId !== undefined && hook.tool_use_id === toolId;
          if (hook.hook_event_name === "Stop" && nativeEnd) stopped = true;
          if (hook.hook_event_name === "UserPromptSubmit" && hook.prompt === message)
            delivered.push(nativeEnd && (action === "escape" || stopped));
        });
        try {
          await active.waitForStatus((status) => status === "ready", 60_000);
          signal.throwIfAborted();
          await active.sendMessage(
            'Call AskUserQuestion exactly once to ask "Which color?" with choices Amber and Blue. After it ends, reply OK.',
          );
          await waitFor(() => permitted && raised[0], "permission and published question", 60_000);
          const request = raised[0]!;
          assert.deepEqual(await active.listQuestions(), [request]);
          assert.equal(active.status, "blocked");
          const queued = active.sendMessage(message);
          void queued.catch(() => undefined);
          await waitFor(
            () =>
              active.terminal
                .snapshot()
                .lines.some(
                  (line) => line.startsWith("  Ask · ") || line.includes("Type something."),
                ),
            "live native question",
            15_000,
          );
          await delay(500, undefined, { signal });
          assert.equal(active.status, "blocked");
          assert.deepEqual(delivered, []);
          assert.ok(!active.terminal.snapshot().text.includes(`MARKER-${action}`));
          if (action === "escape") await active.sendKeys("\x1b");
          else {
            const question = request.questions[0]!;
            const amber = question.options.find((option) => option.label === "Amber");
            assert.ok(amber);
            await active.answerQuestions(
              request.id,
              [{ questionId: question.id, optionIds: [amber.id] }],
              { signal },
            );
          }
          await waitFor(() => nativeEnd, "correlated native question ending", 30_000);
          await waitFor(
            async () => active.status !== "blocked" && (await active.listQuestions()).length === 0,
            "cleared question and released status",
            30_000,
          );
          await waitFor(() => delivered.length > 0, "queued UserPromptSubmit", 60_000);
          await queued;
          assert.deepEqual(delivered, [true]);
          assert.equal(raised.length, 1);
        } finally {
          offHook();
          offActivity();
          offQuestion();
        }
      } finally {
        previousStopped = await cleanup(session).finally(restore);
        if (!previousStopped) t.after(() => assert.fail("Claude shutdown was unconfirmed"));
      }
    });
  }
}
