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

test("C-QUESTION-03 Claude accepts a listed choice and alternative text from the compact picker", {
  skip: skipIf(
    unavailable,
    (!version || compareVersions(version, "2.1.341") < 0) &&
      "requires the compact picker verified on Claude 2.1.341+",
  ),
  timeout: 300_000,
}, async (t) => {
  for (const mode of ["0", "1"]) {
    t.signal.throwIfAborted();
    t.diagnostic(`Code Mode ${mode}`);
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
    let stopped = false;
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
      for (const [index, answer] of ["Blue", "\n[ ] Violet\n"].entries()) {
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
        const request = await waitFor(() => raised[index], "public compact question", 8_000);
        const [question] = request.questions;
        assert.ok(question);
        const blue = question.options.find((option) => option.label === "Blue");
        assert.ok(blue);
        const value = index === 0 ? { optionIds: [blue.id] } : { text: answer };
        t.signal.throwIfAborted();
        await active.answerQuestions(request.id, [{ questionId: question.id, ...value }], {
          signal: t.signal,
        });
        assert.deepEqual(accepted[index], { [question.prompt]: answer });
      }
    } finally {
      t.signal.removeEventListener("abort", onAbort);
      stopped = await stop().finally(restore);
      if (!stopped) {
        t.after(() => assert.fail("Claude shutdown was unconfirmed"));
      }
    }
    if (!stopped) break;
  }
});
