/** Public answers on Claude's compact single-choice picker (PRD §5.10, C-QUESTION-03). */
import assert from "node:assert/strict";
import test from "node:test";
import { compareVersions } from "../../src/core/versions.ts";
import { type ClaudeSessionApi, type ElwoodQuestionRequest, startClaude } from "../../src/index.ts";
import { notZsh, useExportingZdotdir } from "./exporting-zdotdir.ts";
import { cleanup, makeProject, skipIf, skipReason, skipTurns, waitFor } from "./helpers.ts";
import { installedClaudeVersion } from "./pinned/claude.ts";

const unavailable = skipIf(skipReason("claude"), skipTurns, notZsh);
const version = await installedClaudeVersion(unavailable || undefined);

const skip = skipIf(
  unavailable,
  (!version || compareVersions(version, "2.1.341") < 0) &&
    "requires the compact picker verified on Claude 2.1.341+",
);
let previousStopped = true;
// Top-level tests run sequentially so each model-backed PTY shuts down before the next starts.
for (const mode of ["0", "1"]) {
  for (const [kind, answer] of [
    ["listed", "Blue"],
    ["alternative", "\n[ ] Violet\n"],
  ] as const) {
    test(`C-QUESTION-03 Claude accepts ${kind} compact answers in Code Mode ${mode}`, {
      skip,
      timeout: 150_000,
    }, async (t) => {
      assert.ok(previousStopped, "the preceding Claude session must finish shutdown");
      const project = makeProject("claude");
      const env = { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: mode };
      const restore = useExportingZdotdir(
        project.cwd,
        `export CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=${mode}`,
      );
      let session: ClaudeSessionApi | undefined;
      let stopping: Promise<boolean> | undefined;
      const stop = () => (stopping ??= cleanup(session));
      const onAbort = () => {
        void stop();
      };
      try {
        session = await startClaude({
          ...project,
          initialSize: { cols: mode === "1" ? 60 : 140, rows: 48 },
          model: "haiku",
          autotrust: true,
          permissionMode: "bypassPermissions",
          env,
        });
        const active = session;
        t.signal.addEventListener("abort", onAbort, { once: true });
        t.signal.throwIfAborted();
        const raised: ElwoodQuestionRequest[] = [];
        const accepted: unknown[] = [];
        active.on("question", (event) => {
          if (event.phase === "raised") raised.push(event.request);
        });
        active.on("hook", (hook) => {
          if (hook.hook_event_name === "PostToolUse" && hook.tool_name === "AskUserQuestion")
            accepted.push(hook.tool_input.answers);
        });
        await active.waitForStatus((status) => status === "ready", 60_000);
        t.signal.throwIfAborted();
        await active.sendMessage(
          'Call AskUserQuestion once with exactly one single-choice question "Which color?" and options Amber and Blue. After I answer, reply with only my answer.',
        );
        await waitFor(
          () => active.terminal.snapshot().lines.some((line) => line.startsWith("  Ask · ")),
          "compact native question",
          60_000,
        );
        const request = await waitFor(() => raised[0], "public compact question", 8_000);
        const [question] = request.questions;
        assert.ok(question);
        const blue = question.options.find((option) => option.label === "Blue");
        assert.ok(blue);
        const value = kind === "listed" ? { optionIds: [blue.id] } : { text: answer };
        t.signal.throwIfAborted();
        await active.answerQuestions(request.id, [{ questionId: question.id, ...value }], {
          signal: t.signal,
        });
        assert.deepEqual(accepted[0], { [question.prompt]: answer });
      } finally {
        t.signal.removeEventListener("abort", onAbort);
        previousStopped = await stop().finally(restore);
        if (!previousStopped) {
          t.after(() => assert.fail("Claude shutdown was unconfirmed"));
        }
      }
    });
  }
}
